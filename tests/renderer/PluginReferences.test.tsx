import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Board } from '../../src/renderer/board/Board'
import { homeReferences, mergeReferences, useHomeReferences, type References } from '../../src/renderer/plugins/homeReferences'
import { EMPTY_LAYOUT } from '../../src/shared/board'
import { sessionFamilies } from '../../src/shared/outside'
import type { InstalledPlugin } from '../../src/shared/plugins/install'
import type { OrbitBridge } from '../../src/shared/types'
import { outsideRow } from './helpers'

const title = 'DOC-7 — Review changes'
const reference = { id: 'intro', token: crypto.randomUUID(), key: 'DOC-7', status: 'Awaiting review',
  url: 'https://docs.example.org/intro', collapseLeadingKey: true }
const approvalRevision = 'a'.repeat(64) + ':1'
const plugin = { source: { repositoryId: '1', ownerId: '2', pluginId: 'documents' }, enabled: true, approvalRevision } as InstalledPlugin
const source = '1:2:documents'
const row = outsideRow({ id: 'review', title })
const native = { id: 'DOC-9', title: 'Native', status: 'Todo', url: 'https://linear.app/fixture/issue/DOC-9',
  statusType: null, description: null, updatedAt: null }
const label = { cardKey: row.cardKey, text: 'DOC-7', reference }
const notice: References = {
  kind: 'labels', source, approvalRevision, scope: { workspaceId: 'files', userId: 'reader' },
  workspaceSlug: null, labels: [label],
}
const openReference = vi.fn(async () => {})
const bridge = { pluginSurface: { openReference } } as unknown as OrbitBridge
afterEach(() => { cleanup(); vi.clearAllMocks() })

function board(refs: References | null, compact = false, current = row) {
  const links = homeReferences(bridge, [plugin], refs ? [refs] : [], () => true, vi.fn(), vi.fn())
  const layout = compact ? { ...EMPTY_LAYOUT, groups: [{ id: 'docs', label: 'Documents' }], groupOf: { [row.cardKey]: 'docs' } } : EMPTY_LAYOUT
  return <Board families={sessionFamilies([current], Date.now())} links={links} layout={layout} onRenameRow={vi.fn()} onViewSession={vi.fn()} />
}

it.each([false, true])('shows verified status on keyboard focus and hover, opening only on click (compact %s)', async compact => {
  render(board(notice, compact))
  const chip = screen.getByRole('button', { name: 'DOC-7, Awaiting review' })
  expect(chip.querySelector('svg')).toBeTruthy()
  expect(chip).toHaveTextContent(/^DOC-7$/)
  expect(screen.getByRole('button', { name: 'Open ' + title })).toHaveTextContent(/^Review changes$/)
  act(() => chip.focus())
  expect(await screen.findByRole('tooltip')).toHaveTextContent(/^Awaiting review$/)
  act(() => chip.blur())
  fireEvent.mouseEnter(chip)
  expect(await screen.findByRole('tooltip')).toHaveTextContent(/^Awaiting review$/)
  expect(openReference).not.toHaveBeenCalled()
  fireEvent.click(chip)
  expect(openReference).toHaveBeenCalledExactlyOnceWith({ source, approvalRevision, cardKey: row.cardKey, token: reference.token })
  if (!compact) {
    fireEvent.click(screen.getByRole('button', { name: 'Rename ' + title }))
    expect(screen.getByRole('textbox', { name: 'Session name' })).toHaveValue(title)
  }
})

it('keeps plain text inert, preserves native badges after revocation and restores the full title', () => {
  const current = { ...row, tickets: [native] }
  const { rerender } = render(board({ ...notice, labels: [label, { cardKey: row.cardKey, text: 'Draft' }] }, false, current))
  expect(screen.getByText('Draft').closest('button')).toBeNull()
  expect(screen.getByRole('button', { name: /DOC-7, Awaiting/ })).toBeInTheDocument()
  rerender(board(null, false, current))
  expect(screen.queryByText('Draft')).toBeNull()
  expect(screen.queryByRole('button', { name: /DOC-7, Awaiting/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Linear ticket DOC-9, Todo' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Open ' + title })).toHaveTextContent(title)
})

it('deduplicates destinations, keeps same-key native destinations separate, and clears prior account labels', () => {
  const current = { ...row, tickets: [{ ...native, id: 'DOC-7' }] }
  const duplicate = { ...label, reference: { ...reference, token: crypto.randomUUID() } }
  const { rerender } = render(board({ ...notice, labels: [label, duplicate] }, false, current))
  expect(screen.getAllByRole('button', { name: /DOC-7, / })).toHaveLength(2)
  expect(screen.getByRole('button', { name: 'Open ' + title })).toHaveTextContent(title)
  const matched = { ...current, tickets: [{ ...current.tickets[0]!, url: reference.url }] }
  rerender(board(notice, false, matched))
  expect(screen.getAllByRole('button', { name: /DOC-7, / })).toHaveLength(1)
  const changed = mergeReferences(notice, { ...notice, scope: { ...notice.scope, userId: 'new' }, partial: 'another', labels: [] })
  expect(changed.labels).toEqual([])
})

it.each(['DOC-7', 'DOC-7 — …', 'DOC-7 and DOC-8', 'DOC-8 — Other', 'Review DOC-7'])('preserves %s', raw => {
  render(board(notice, false, { ...row, title: raw }))
  expect(screen.getByRole('button', { name: 'Open ' + raw })).toHaveTextContent(raw)
})

it('only hides the prefix when requested and a matching chip is visible', () => {
  const optOut = { ...label, reference: { ...reference, collapseLeadingKey: false } }
  const { rerender } = render(board({ ...notice, labels: [optOut] }))
  expect(screen.getByRole('button', { name: 'Open ' + title })).toHaveTextContent(title)
  rerender(board(null))
  expect(screen.getByRole('button', { name: 'Open ' + title })).toHaveTextContent(title)
})

it('keeps same-key references from distinct approved accounts separate and binds each click to its own source', () => {
  const second = { ...plugin, source: { ...plugin.source, repositoryId: '3', pluginId: 'articles' } }
  const duplicate = { ...label, reference: { ...reference, token: crypto.randomUUID(), status: 'Published' } }
  const other = { ...notice, source: '3:2:articles', scope: { ...notice.scope, userId: 'second' }, labels: [duplicate] }
  const links = homeReferences(bridge, [plugin, second], [notice, other], () => true, vi.fn(), vi.fn())
  render(<Board families={sessionFamilies([row], Date.now())} links={links} onViewSession={vi.fn()} />)
  expect(screen.getByRole('button', { name: 'DOC-7, Awaiting review' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'DOC-7, Published' }))
  expect(openReference).toHaveBeenCalledExactlyOnceWith({
    source: other.source, approvalRevision, cardKey: row.cardKey, token: duplicate.reference.token,
  })
  expect(screen.getByRole('button', { name: 'Open ' + title })).toHaveTextContent(title)
})

it('an update to one family never extends the lifetime of another family’s labels', () => {
  const stale = { ...label, expiresAt: Date.now() - 1 }
  const partial = { ...notice, partial: 'different', labels: [{ cardKey: 'different', text: 'Draft' }] }
  const merged = mergeReferences({ ...notice, labels: [stale] }, partial)
  render(board(merged))
  expect(screen.queryByRole('button', { name: 'DOC-7, Awaiting review' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Open ' + title })).toHaveTextContent(title)
})

it('handles an exact non-ticket identifier without treating its punctuation as a pattern', () => {
  const key = 'Guide/3.2'
  const raw = key + ' — Review changes'
  const labels = [{ ...label, text: key, reference: { ...reference, key } }]
  const { rerender } = render(board({ ...notice, labels }, false, { ...row, title: raw }))
  expect(screen.getByRole('button', { name: 'Open ' + raw })).toHaveTextContent(/^Review changes$/)
  for (const ambiguous of [key + ' — ' + key, 'Guide/3X2 — Review changes', key + ' — Compare DOC-9']) {
    rerender(board({ ...notice, labels }, false, { ...row, title: ambiguous }))
    expect(screen.getByRole('button', { name: 'Open ' + ambiguous })).toHaveTextContent(ambiguous)
  }
})

it('clears only the expired contribution and invalidates pending clicks immediately on revoke', () => {
  vi.useFakeTimers()
  try {
    const { result } = renderHook(() => useHomeReferences())
    act(() => result.current.receiveReferences(notice))
    act(() => vi.advanceTimersByTime(60_000))
    act(() => result.current.receiveReferences({ ...notice, source: '3:2:articles' }))
    act(() => vi.advanceTimersByTime(240_000))
    expect(result.current.references.map(item => item.source)).toEqual(['3:2:articles'])
    const active = result.current.references[0]!
    act(() => {
      result.current.clearReferences(active.source)
      expect(result.current.current(active)).toBe(false)
    })
    expect(result.current.references).toEqual([])
  } finally {
    vi.useRealTimers()
  }
})
