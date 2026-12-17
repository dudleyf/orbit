import { describe, expect, it } from 'vitest'
import type { ThreadItem } from '../../src/shared/thread'
import { applyThreadChanges, sameItem, threadChanges } from '../../src/shared/threadChanges'

const at = '2026-12-17T10:00:00Z'
const later = '2026-12-17T10:01:00Z'
const user = {
  kind: 'user', id: 'user', text: 'request', at, images: ['one', 'two'], imagesOmitted: 1, files: ['request.txt'],
} satisfies ThreadItem
const assistant = { kind: 'assistant', id: 'assistant', text: 'reply', at, files: ['reply.txt'] } satisfies ThreadItem
const tools = {
  kind: 'tools', id: 'tools', calls: [{ name: 'Read', summary: 'request.txt' }, { name: 'Write', summary: 'reply.txt' }],
} satisfies ThreadItem
const shell = { kind: 'shell', id: 'shell', at, command: 'pwd', stdout: '/tmp', stderr: '' } satisfies ThreadItem
const notice = { kind: 'notice', id: 'notice', text: 'Working', at } satisfies ThreadItem
const base = [user, assistant, tools, shell, notice]

describe('thread changes', () => {
  it('reuses the original array for identical arrays and unchanged deep copies', () => {
    for (const after of [base, structuredClone(base)]) {
      const change = threadChanges(base, after)
      expect(change).toEqual({ prefix: base.length, suffix: 0, items: [] })
      expect(applyThreadChanges(base, change)).toBe(base)
    }
    expect(sameItem(tools, tools)).toBe(true)
  })

  it('appends only the new items and retains the original prefix objects', () => {
    const before = [user, assistant]
    const after = [...structuredClone(before), tools, shell]
    const change = threadChanges(before, after)
    expect(change).toEqual({ prefix: 2, suffix: 0, items: [tools, shell] })
    const applied = applyThreadChanges(before, change)
    expect(applied).toEqual(after)
    expect(applied[0]).toBe(user)
    expect(applied[1]).toBe(assistant)
    expect(applied[2]).toBe(tools)
    expect(applied[3]).toBe(shell)
  })

  it('sends an early image eviction and a tail append with one reuse range for the history', () => {
    const history = Array.from({ length: 5_000 }, (_, i) => ({ ...assistant, id: `history-${i}` }))
    const before = [notice, user, ...history]
    const edited = { ...user, images: ['two'], imagesOmitted: 2 }
    const after = structuredClone([notice, edited, ...history, tools])
    const change = threadChanges(before, after)
    expect(change).toEqual({
      prefix: 1,
      suffix: 0,
      items: [edited, tools],
      reuse: [{ at: 2, from: 2, count: history.length }],
    })
    const applied = applyThreadChanges(before, change)
    expect(applied).toEqual(after)
    expect(applied[0]).toBe(notice)
    expect(applied[1]).toBe(after[1])
    expect(history.every((item, i) => applied[i + 2] === item)).toBe(true)
    expect(applied.at(-1)).toBe(after.at(-1))
  })

  it('deletes the middle without mutating the input arrays', () => {
    const before = [user, assistant, tools, shell, notice]
    const after = structuredClone([user, shell, notice])
    Object.freeze(before)
    Object.freeze(after)
    const change = threadChanges(before, after)
    expect(change).toEqual({ prefix: 1, suffix: 2, items: [] })
    Object.freeze(change.items)
    Object.freeze(change)
    const applied = applyThreadChanges(before, change)
    expect(applied).toEqual(after)
    expect(applied[0]).toBe(user)
    expect(applied[1]).toBe(shell)
    expect(applied[2]).toBe(notice)
  })

  it('keeps the shared prefix and suffix from overlapping in either list', () => {
    const before = [user, assistant]
    const after = [user, assistant, assistant]
    const addition = threadChanges(before, after)
    const removal = threadChanges(after, before)
    expect(addition).toEqual({ prefix: 2, suffix: 0, items: [assistant] })
    expect(removal).toEqual({ prefix: 2, suffix: 0, items: [] })
    expect(applyThreadChanges(before, addition)).toEqual(after)
    expect(applyThreadChanges(after, removal)).toEqual(before)
  })

  it('keeps the new order and reuses unchanged objects inside the replacement', () => {
    const edited = { ...shell, stdout: '/work' }
    const after = structuredClone([user, tools, assistant, edited, notice])
    const change = threadChanges(base, after)
    expect(change).toEqual({
      prefix: 1,
      suffix: 1,
      items: [edited],
      reuse: [{ at: 1, from: 2, count: 1 }, { at: 2, from: 1, count: 1 }],
    })
    const applied = applyThreadChanges(base, change)
    expect(applied).toEqual(after)
    expect(applied[0]).toBe(user)
    expect(applied[1]).toBe(tools)
    expect(applied[2]).toBe(assistant)
    expect(applied[3]).toBe(after[3])
    expect(applied[4]).toBe(notice)
  })

  it('coalesces consecutive moved items and restores them on both sides of an insertion', () => {
    const inserted = { ...notice, id: 'inserted' }
    const after = structuredClone([user, shell, notice, inserted, assistant, tools])
    const change = threadChanges(base, after)
    expect(change).toEqual({
      prefix: 1,
      suffix: 0,
      items: [inserted],
      reuse: [{ at: 1, from: 3, count: 2 }, { at: 4, from: 1, count: 2 }],
    })
    const applied = applyThreadChanges(base, change)
    expect(applied).toEqual(after)
    expect([user, shell, notice, after[3], assistant, tools].every((item, i) => applied[i] === item)).toBe(true)
  })

  it('handles empty lists in either direction', () => {
    const empty: ThreadItem[] = []
    const unchanged = threadChanges(empty, [])
    const added = threadChanges(empty, base)
    const removed = threadChanges(base, empty)
    expect(unchanged).toEqual({ prefix: 0, suffix: 0, items: [] })
    expect(added).toEqual({ prefix: 0, suffix: 0, items: base })
    expect(removed).toEqual({ prefix: 0, suffix: 0, items: [] })
    expect(applyThreadChanges(empty, unchanged)).toBe(empty)
    expect(applyThreadChanges(empty, added)).toEqual(base)
    expect(applyThreadChanges(base, removed)).toEqual(empty)
  })

  it.each<[string, ThreadItem, ThreadItem]>([
    ['ID', assistant, { ...assistant, id: 'different' }],
    ['kind', notice, { ...notice, kind: 'assistant' }],
    ['user text', user, { ...user, text: 'another request' }],
    ['user time', user, { ...user, at: null }],
    ['user images', user, { ...user, images: ['two', 'one'] }],
    ['user image count', user, { ...user, imagesOmitted: 0 }],
    ['user files', user, { ...user, files: ['other.txt'] }],
    ['absent versus empty image arrays', { ...user, images: undefined }, { ...user, images: [] }],
    ['assistant text', assistant, { ...assistant, text: 'another reply' }],
    ['assistant time', assistant, { ...assistant, at: later }],
    ['assistant files', assistant, { ...assistant, files: undefined }],
    ['tool name', tools, { ...tools, calls: [{ ...tools.calls[0]!, name: 'List' }, tools.calls[1]!] }],
    ['tool summary', tools, { ...tools, calls: [{ ...tools.calls[0]!, summary: 'other.txt' }, tools.calls[1]!] }],
    ['tool count', tools, { ...tools, calls: tools.calls.slice(1) }],
    ['tool order', tools, { ...tools, calls: tools.calls.toReversed() }],
    ['shell time', shell, { ...shell, at: later }],
    ['shell command', shell, { ...shell, command: null }],
    ['shell stdout', shell, { ...shell, stdout: '/work' }],
    ['shell stderr', shell, { ...shell, stderr: 'failed' }],
    ['notice text', notice, { ...notice, text: 'Waiting' }],
    ['notice time', notice, { ...notice, at: later }],
  ])('sends an edit to %s', (_field, oldItem, newItem) => {
    expect(sameItem(oldItem, newItem)).toBe(false)
    expect(sameItem(newItem, oldItem)).toBe(false)
    const before = [oldItem]
    const change = threadChanges(before, [newItem])
    expect(change).toEqual({ prefix: 0, suffix: 0, items: [newItem] })
    expect(applyThreadChanges(before, change)[0]).toBe(newItem)
  })

  it('applies a replacement larger than the spread argument limit', () => {
    const before = [user, assistant, notice]
    const replacement = Array.from({ length: 200_000 }, (_, i) => ({ ...assistant, id: `reply-${i}` }))
    const after = [structuredClone(user), ...replacement, structuredClone(notice)]
    const change = threadChanges(before, after)
    expect(change.prefix).toBe(1)
    expect(change.suffix).toBe(1)
    expect(change.items.length).toBe(replacement.length)
    const applied = applyThreadChanges(before, change)
    expect(applied.length).toBe(after.length)
    expect(applied[0]).toBe(user)
    expect(applied[applied.length - 1]).toBe(notice)
    expect(replacement.every((item, i) => applied[i + 1] === item)).toBe(true)
  })
})
