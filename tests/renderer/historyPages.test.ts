import { describe, expect, it } from 'vitest'
import { historyPages, PAGE_SIZE, type HistoryPage } from '../../src/renderer/thread/historyPages'
import { withNotices, type ThreadItem } from '../../src/shared/thread'

const messages = (length: number, prefix = 'm'): ThreadItem[] =>
  Array.from({ length }, (_, i) => ({ kind: 'assistant', at: null, id: prefix + i, text: 'Reply ' + i }))

function partition(items: ThreadItem[], previous: HistoryPage[] = []) {
  const pages = historyPages(items, previous)
  expect(pages.flatMap((p) => p.rows)).toEqual(items)
  expect(new Set(pages.map((p) => p.key)).size).toBe(pages.length)
  expect(pages.every((p) => p.rows.length > 0 && p.rows.length <= 2 * PAGE_SIZE)).toBe(true)
  return pages
}

describe('thread history pages', () => {
  it('reuses unchanged pages while streaming, including when the next message starts a page', () => {
    const items = messages(PAGE_SIZE * 2)
    const pages = partition(items)
    const edited = [...items.slice(0, -1), { ...items.at(-1)!, text: 'streaming' }]
    const updated = partition(edited, pages)
    expect(updated[0]).toBe(pages[0])
    expect(updated[1]).not.toBe(pages[1])
    expect(updated[1].key).toBe(pages[1].key)
    const appended = partition([...edited, ...messages(1, 'next')], updated)
    expect(appended[0]).toBe(updated[0])
    expect(appended[1]).toBe(updated[1])
  })

  it('keeps later rows under their original parents when the preceding boundary disappears', () => {
    const items = messages(PAGE_SIZE * 3)
    const pages = partition(items)
    const shorter = partition(items.filter((_, i) => i !== PAGE_SIZE - 1), pages)
    expect(shorter[1]).toBe(pages[1])
    const restored = partition([...messages(1, 'notice'), ...items], shorter)
    expect(restored[1].key).toBe(pages[1].key)
    expect(restored[2]).toBe(pages[2])
    expect(partition(items.slice(PAGE_SIZE * 2), restored)[0]).toBe(pages[2])
  })

  it('does not move a tool to the previous page when a timed notice shifts past it', () => {
    const earlier = messages(PAGE_SIZE - 1)
    const notice = { kind: 'notice' as const, id: 'notice', text: 'Speed', at: '2026-12-17T00:00:00Z' }
    const x = { kind: 'assistant' as const, id: 'x', text: 'X', at: '2026-12-17T00:00:01Z' }
    const tool = { kind: 'tools' as const, id: 'tool', calls: [] }
    const y = { ...x, id: 'y', at: '2026-12-17T00:00:02Z' }
    const pages = partition(withNotices([...earlier, x, tool, y], [notice]))
    const updated = partition(withNotices([...earlier, tool, y], [notice]), pages)
    expect(updated.find((page) => page.rows.includes(tool))?.key).toBe(pages[1].key)
  })

  it('bounds a large backfill, then handles appends, replacement and an empty thread', () => {
    const items = messages(PAGE_SIZE + 2)
    const pages = partition(items)
    const all = [...messages(11 * PAGE_SIZE, 'earlier'), ...items]
    const expanded = partition(all, pages)
    expect(expanded.at(-1)).toBe(pages[1])
    const appended = partition([...all, ...messages(PAGE_SIZE, 'next')], expanded)
    const replacement = partition(messages(PAGE_SIZE, 'new'), appended)
    expect(partition([], replacement)).toEqual([])
  })
})
