import { act, renderHook } from '@testing-library/react'
import { useMemo } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { createFixtureBridge, sampleSeed } from '../../../src/renderer/fixtures/orbit.fixture'
import { stackSessions } from '../../../src/renderer/linear/sessions'
import { useLinearLinks } from '../../../src/renderer/linear/useLinearLinks'
import { useLinearProject } from '../../../src/renderer/linear/useLinearProject'
import { EMPTY_LAYOUT } from '../../../src/shared/board'
import type { Catalog, Issue, IssueMatch, LinkSnapshot, Read } from '../../../src/shared/linear'
import type { LinkBook } from '../../../src/shared/linearLinks'
import type { OutsideRow } from '../../../src/shared/types'
import { deferred } from '../../deferred'
import { outsideRow } from '../helpers'

const { catalog, issues } = sampleSeed().linear!
const scope = catalog.scope
const project = catalog.projects[0]
const other = { id: crypto.randomUUID(), key: 'P-2', name: 'Other' }
const local = issues.find(row => row.key === 'ENG-10')!
const remote = { key: 'OPS-7', title: 'Export', id: crypto.randomUUID(), projectId: null }
const moved = { ...local, projectId: other.id, key: remote.key, title: remote.title, id: remote.id }
const row = outsideRow({ id: 'root', firstMessage: 'Fix https://linear.app/example/issue/OPS-7/details' })
const cardKey = row.cardKey
const settled = () => act(async () => {})

function setup(rows: OutsideRow[] = [row], visible = true, book?: LinkBook) {
  const bridge = createFixtureBridge({
    outside: rows, linear: { catalog: { ...catalog, projects: [project, other], workspaceSlug: 'example', book },
      issues: [...issues, moved], details: [] },
    settings: { ['linear.' + scope.workspaceId + '.' + scope.userId + '.project']: project.id },
  })
  const resolve = vi.spyOn(bridge.linear, 'resolve')
  const saveLinks = vi.spyOn(bridge.linear, 'saveLinks')
  const links = vi.spyOn(bridge.linear, 'links')
  const page = renderHook(({ rows, visible }) => useLinearProject(bridge, visible, false, rows), { initialProps: { rows, visible } })
  const rerender = (rows: OutsideRow[], show = visible) => page.rerender({ rows, visible: show })
  return { result: page.result, bridge, links, resolve, saveLinks, rerender }
}

describe('Linear session discovery', () => {
  it('uses the pinned project even with no issues, leaving other projects and explicit unlinks alone', async () => {
    const named = outsideRow({ id: 'named', provider: 'codex', title: 'P-2 Rollout', firstMessage: 'Fix ENG-10',
      lastTurn: 'in_progress', processRunning: true })
    const unlinked = outsideRow({ id: 'unlinked', title: 'P-2 Rollout' })
    const blocked = outsideRow({ id: 'other-account', title: 'P-2 Rollout' })
    const unlink = { primary: null, related: [], source: 'manual' as const, revision: 1, startedAt: 1 }
    const { result, resolve, bridge } = setup([named, unlinked, blocked], true, {
      entries: { [unlinked.cardKey]: unlink }, blocked: [unlinked.cardKey, blocked.cardKey],
    })
    await settled()
    expect(result.current.links.book.entries).toEqual({ [unlinked.cardKey]: unlink })
    vi.spyOn(bridge.linear, 'issues').mockResolvedValue({ kind: 'ok', value: [] })
    await act(async () => result.current.togglePin(other.id))
    expect(result.current.links.book.entries).toEqual({
      [unlinked.cardKey]: unlink,
      [named.cardKey]: expect.objectContaining({ primary: null, directProjectId: other.id, source: 'title', revision: 1 }),
    })
    expect(result.current.sessions.working).toEqual(new Set([other.id]))
    expect(resolve).not.toHaveBeenCalled()
  })

  it('rejects extra fields in fixture project edits just as the IPC handler does', async () => {
    const { bridge } = setup([row], false)
    const edit = { cardKey, expectedRevision: 0, source: 'manual' as const, primary: null, directProjectId: project.id, related: [] }
    const extra = { ...edit, extra: true }
    await expect(bridge.linear.saveLinks(scope, [extra])).rejects.toThrow('Invalid Linear link edits')
    expect(await bridge.linear.links(scope)).toMatchObject({ value: { book: { entries: {}, blocked: [] } } })
    await expect(bridge.linear.saveLinks(scope, [edit])).resolves.toMatchObject({
      kind: 'ok', value: { entries: { [cardKey]: { primary: null, directProjectId: project.id, related: [] } } },
    })
  })

  it('checks retained titles locally, ignores foreign URLs and never sends unscoped keys', async () => {
    const rows = [
      { ...row, title: 'ENG-10 Weekly reports', firstMessage: 'See ENG-8 as an example', lastActivityAt: '2020-01-01' },
      outsideRow({ id: 'other', title: 'UNKNOWN-7 Weekly reports' }),
      outsideRow({ id: 'foreign', title: 'https://linear.app/other/issue/ENG-10' }),
      outsideRow({ id: 'child', title: 'ENG-10', parentId: 'root' }),
    ]
    const { result, rerender, links, resolve, saveLinks } = setup(rows)
    await settled()
    expect(result.current.links.book.entries[cardKey]).toMatchObject({ primary: local.id, source: 'title' })
    expect(result.current.links.candidates.get(cardKey)?.suggestions[0].key).toBe('ENG-8')
    rerender(rows.map(item => ({ ...item })))
    await settled()
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [local.id])
    expect(links).not.toHaveBeenCalled()
    expect(saveLinks).toHaveBeenCalledExactlyOnceWith(scope, [{
      cardKey, primary: local.id, related: [], source: 'title', expectedRevision: 0, candidate: { key: local.key, scoped: false },
    }])
  })

  it('only verifies the account on Home when the user opens the editor and does no automatic discovery there', async () => {
    const { result, links, resolve, saveLinks } = setup([row], false)
    await settled()
    expect(links).not.toHaveBeenCalled()
    await act(async () => result.current.links.openLinks(row))
    expect(links).toHaveBeenCalledOnce()
    expect(result.current.links.scope).toEqual(scope)
    expect(result.current.links.candidates.get(cardKey)?.automatic?.key).toBe('OPS-7')
    expect(resolve).not.toHaveBeenCalled()
    expect(saveLinks).not.toHaveBeenCalled()
    await act(async () => {
      await result.current.links.save({ cardKey, expectedRevision: 0, primary: remote.id, related: [] }, [remote])
      result.current.links.closeLinks()
    })
    expect(result.current.links.issues.get(remote.id)).toEqual(remote)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('resolves the related issue while editing a direct project and clears verified project names on access loss', async () => {
    const entries = { [cardKey]: { primary: null, directProjectId: project.id, related: [remote.id], source: 'manual' as const,
      revision: 1, startedAt: 1 } }
    const { result, bridge, links, resolve, saveLinks } = setup([row], false, { entries, blocked: [cardKey] })
    const catalogRead = vi.spyOn(bridge.linear, 'catalog')
    await settled()
    expect(catalogRead).not.toHaveBeenCalled()
    await act(async () => result.current.links.openLinks(row))
    expect(links).toHaveBeenCalledExactlyOnceWith(undefined)
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [remote.id])
    expect(result.current.links.issues.get(remote.id)).toMatchObject({ id: remote.id })
    expect(catalogRead).not.toHaveBeenCalled()
    await act(async () => {
      const verified = await result.current.links.loadProjects(scope)
      if (verified.kind === 'ok') result.current.links.rememberProjects(verified.value)
    })
    expect(result.current.links.projectNames.get(project.id)).toBe(project.name)
    await act(async () => result.current.links.closeLinks())
    expect(result.current.links.projectNames.get(project.id)).toBe(project.name)
    expect(catalogRead).toHaveBeenCalledOnce()
    await act(async () => result.current.links.accessLost({ kind: 'denied', message: 'Access lost' }))
    expect(result.current.links.projectNames.size).toBe(0)
    expect(saveLinks).not.toHaveBeenCalled()
  })

  it('clears verified Home links and metadata if a project read denies access after Linear is hidden', async () => {
    const direct = outsideRow({ id: 'direct' })
    const rows = [row, direct]
    const manual = { source: 'manual' as const, related: [], revision: 1, startedAt: 1 }
    const entries = {
      [cardKey]: { ...manual, primary: local.id },
      [direct.cardKey]: { ...manual, primary: null, directProjectId: project.id },
    }
    const { result, bridge, links, resolve, rerender } = setup(rows, true, { entries, blocked: Object.keys(entries) })
    const pending = deferred<Read<Issue[]>>()
    const issueRead = bridge.linear.issues
    vi.spyOn(bridge.linear, 'issues').mockImplementation(at => at.projectId === other.id ? pending.promise : issueRead(at))
    const catalogRead = vi.spyOn(bridge.linear, 'catalog')
    await settled()
    await act(async () => result.current.select(other.id))
    await act(async () => rerender(rows, false))
    expect(result.current.links.homeIssues?.get(local.id)?.title).toBe(local.title)
    expect(result.current.links.projectNames.get(project.id)).toBe(project.name)
    expect(result.current.links.book.entries).toEqual(entries)
    const existingReads = [links.mock.calls.length, resolve.mock.calls.length, catalogRead.mock.calls.length]

    await act(async () => pending.resolve({ kind: 'denied', message: 'Access lost on Home' }))
    expect(result.current.catalog).toBeNull()
    expect(result.current.links.scope).toBeUndefined()
    expect(result.current.links.book.entries).toEqual({})
    expect(result.current.links.projectNames.size).toBe(0)
    expect(result.current.links.verified.size).toBe(0)
    expect(result.current.links.homeIssues).toBeUndefined()
    expect([links.mock.calls.length, resolve.mock.calls.length, catalogRead.mock.calls.length]).toEqual(existingReads)
  })

  it('discards the old stack when the Home editor verifies a new account and keeps the editor usable', async () => {
    const rows = [row]
    const { result, bridge, links, rerender } = setup(rows, true, { entries: {}, blocked: [] })
    await settled()
    const previous = result.current.catalog
    await act(async () => result.current.openDraft({ ...scope, projectId: project.id, issueId: local.id }))
    const draft = result.current.draft!
    expect(result.current.pages.has(project.id)).toBe(true)
    expect(draft).toMatchObject({ issue: { title: local.title } })

    const next = { ...scope, userId: crypto.randomUUID() }
    links.mockClear().mockResolvedValueOnce({
      kind: 'ok', value: { scope: next, workspaceSlug: 'example', book: { entries: {}, blocked: [] } },
    })
    await act(async () => rerender(rows, false))
    expect(result.current.catalog).toBe(previous)
    await act(async () => result.current.links.openLinks(row))
    expect(result.current.links.scope).toEqual(next)
    expect(result.current.links.editing).toEqual(row)
    expect(links).toHaveBeenCalledExactlyOnceWith(undefined)
    expect(result.current.catalog).toBeNull()
    expect(result.current.pages.size).toBe(0)
    expect(result.current.draft).toBeNull()
    expect(result.current.isDraftOpen(draft)).toBe(false)

    const pending = deferred<Read<Catalog>>()
    vi.spyOn(bridge.linear, 'catalog').mockReturnValueOnce(pending.promise)
    await act(async () => result.current.links.closeLinks())
    await act(async () => rerender(rows, true))
    expect(result.current.projects).toEqual([])
    expect(result.current.draft).toBeNull()
    await act(async () => pending.resolve({ kind: 'transient', message: 'Try again' }))
    expect(result.current.error?.message).toBe('Try again')
    expect(result.current.catalog).toBeNull()
    expect(result.current.pages.size).toBe(0)
    expect(result.current.draft).toBeNull()
  })

  it('prioritizes live families, skips blocked sessions and never borrows URL evidence for a bare key', async () => {
    const blocked = outsideRow({ id: 'blocked', title: 'ENG-10' })
    const live = outsideRow({ id: 'live', firstMessage: 'https://linear.app/example/issue/OPS-9', needsYou: true })
    const bare = outsideRow({ id: 'plain', title: 'OPS-7' })
    const { result, resolve, rerender } = setup([row, blocked, live, bare], true, { entries: {}, blocked: [blocked.cardKey] })
    await settled()
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, ['OPS-9', 'OPS-7'])
    expect(Object.keys(result.current.links.book.entries)).toEqual([cardKey])
    rerender([row, blocked, { ...live, needsYou: false }, bare])
    await settled()
    expect(resolve).toHaveBeenCalledOnce()
  })

  it('discovers active projects before their trees arrive and only matches a bare title after pinning', async () => {
    const bare = outsideRow({ id: 'bare', title: 'OPS-7' })
    const unlinked = outsideRow({ id: 'unlinked', title: 'OPS-7' })
    const linked = outsideRow({ id: 'linked', processRunning: true, lastTurn: 'in_progress' })
    const scoped = outsideRow({ id: 'scoped', title: 'https://linear.app/example/issue/NOT-99' })
    const rows = [linked, bare, unlinked, scoped]
    const book = {
      entries: {
        [linked.cardKey]: { primary: moved.id, related: [], source: 'manual' as const, revision: 1, startedAt: 1 },
        [unlinked.cardKey]: { primary: null, related: [], source: 'manual' as const, revision: 1, startedAt: 1 },
      },
      blocked: [linked.cardKey, unlinked.cardKey],
    }
    const workspace = { ...catalog, projects: [project, other], workspaceSlug: 'example', book }
    const bridge = createFixtureBridge({ outside: rows, linear: { catalog: workspace, issues: [moved], details: [] } })
    const saveLinks = vi.spyOn(bridge.linear, 'saveLinks')
    const resolve = vi.spyOn(bridge.linear, 'resolve')
    const initialProps = { rows, issues: [] as Issue[], pinnedIssues: [] as Issue[] }
    const accessLost = vi.fn()
    const { result, rerender } = renderHook(props => {
      const freshPages = useMemo(() => [{ issues: props.issues }], [props.issues])
      return useLinearLinks(bridge, true, props.rows, {
        catalog: workspace, issues: props.issues, freshPages, pinnedIssues: props.pinnedIssues,
      }, accessLost)
    }, { initialProps })
    const now = Date.now()
    const index = (rows: OutsideRow[]) => stackSessions(workspace, rows, EMPTY_LAYOUT, now, result.current)

    await settled()
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [moved.id, 'NOT-99'])
    expect(index(rows).active).toEqual(new Set([other.id]))
    expect(index(rows).working).toEqual(new Set([other.id]))
    const stale = { ...moved, projectId: project.id }
    rerender({ ...initialProps, issues: [stale] })
    await settled()
    expect(index(rows).active).toEqual(new Set([other.id]))

    rerender({ ...initialProps, issues: [moved] })
    await settled()
    expect(result.current.issues.get(moved.id)).toEqual(moved)
    expect(saveLinks).not.toHaveBeenCalled()

    const waiting = [{ ...linked, needsYou: true }, bare, unlinked, scoped]
    rerender({ ...initialProps, rows: waiting, issues: [moved] })
    await settled()
    expect(index(waiting).active).toEqual(new Set([other.id]))
    expect(index(waiting).working.size).toBe(0)
    expect(index(waiting).totals.get(other.id)).toEqual({ working: 0, waiting: 1 })
    const idle = [{ ...linked, processRunning: false, lastTurn: 'completed' as const }, bare, unlinked, scoped]
    rerender({ ...initialProps, rows: idle, issues: [moved] })
    await settled()
    expect(index(idle).active.size).toBe(0)
    expect(index(idle).byProject.get(other.id)?.byIssue.get(moved.id)?.idle[0].row.id).toBe(linked.id)
    expect(resolve.mock.calls).toEqual([[scope, [moved.id, 'NOT-99']], [scope, [moved.id]]])

    rerender({ ...initialProps, rows: idle, issues: [moved], pinnedIssues: [moved] })
    await settled()
    expect(saveLinks).toHaveBeenCalledExactlyOnceWith(scope, [{
      cardKey: bare.cardKey, primary: moved.id, related: [], source: 'title', expectedRevision: 0, candidate: { key: moved.key, scoped: false },
    }])
    expect(result.current.book.entries[unlinked.cardKey].primary).toBeNull()
    expect(resolve.mock.calls).toEqual([[scope, [moved.id, 'NOT-99']], [scope, [moved.id]]])
  })

  it('keeps verifying a linked UUID when an old project tree arrives during resolution', async () => {
    const linked = outsideRow({ id: 'linked', processRunning: true, lastTurn: 'in_progress' })
    const rows = [linked]
    const book = {
      entries: { [linked.cardKey]: { primary: moved.id, related: [], source: 'manual' as const, revision: 1, startedAt: 1 } },
      blocked: [linked.cardKey],
    }
    const workspace = { ...catalog, projects: [project, other], book }
    const bridge = createFixtureBridge({ outside: rows, linear: { catalog: workspace, issues: [moved], details: [] } })
    const pending = deferred<Read<IssueMatch[]>>()
    const resolve = vi.spyOn(bridge.linear, 'resolve').mockReturnValueOnce(pending.promise)
    const accessLost = vi.fn()
    const pinnedIssues: Issue[] = []
    const { result, rerender } = renderHook(({ issues }) => {
      const freshPages = useMemo(() => [{ issues }], [issues])
      return useLinearLinks(bridge, true, rows, {
        catalog: workspace, issues, freshPages, pinnedIssues,
      }, accessLost)
    }, { initialProps: { issues: [] as Issue[] } })
    await settled()
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [moved.id])

    rerender({ issues: [{ ...moved, projectId: project.id }] })
    await settled()
    await act(async () => pending.resolve({ kind: 'ok', value: [moved] }))

    expect(result.current.issues.get(moved.id)?.projectId).toBe(other.id)
    expect(stackSessions(workspace, rows, EMPTY_LAYOUT, Date.now(), result.current).active).toEqual(new Set([other.id]))
    expect(resolve).toHaveBeenCalledOnce()
  })

  it('keeps verified projectless references on Home and rechecks them only on explicit opens', async () => {
    const verified = { ...remote, url: 'https://linear.app/example/issue/OPS-7', status: 'Ready to review', statusType: 'started' as const }
    const second = outsideRow({ id: 'second' })
    const { result, links, resolve, rerender } = setup([row, second], false)
    await act(async () => result.current.links.openLinks(row))
    await act(async () => {
      await result.current.links.save({ cardKey, expectedRevision: 0, primary: remote.id, related: [] }, [verified])
      result.current.links.closeLinks()
    })
    const pending = deferred<Read<IssueMatch[]>>()
    resolve.mockReturnValueOnce(pending.promise)
    await act(async () => result.current.links.openLinks(second))
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [remote.id])
    expect(result.current.links.issues.has(remote.id)).toBe(false)
    expect(result.current.links.homeLabels?.get(remote.id)).toBe(remote.key)
    expect(result.current.links.homeIssues?.get(remote.id)).toEqual(verified)
    await act(async () => result.current.links.closeLinks())
    expect(result.current.links.homeLabels?.get(remote.id)).toBe(remote.key)
    expect(result.current.links.homeIssues?.get(remote.id)).toEqual(verified)
    await act(async () => pending.resolve({ kind: 'ok', value: [] }))
    rerender([{ ...row, title: 'Another name' }, second])
    await settled()
    expect(links).toHaveBeenCalledTimes(2)
    expect(resolve).toHaveBeenCalledOnce()
    expect(result.current.links.homeLabels?.get(remote.id)).toBe(remote.key)
    expect(result.current.links.homeIssues?.get(remote.id)).toEqual(verified)
    resolve.mockResolvedValueOnce({ kind: 'ok', value: [verified] })
    await act(async () => result.current.links.openLinks(second))
    await act(async () => result.current.links.closeLinks())
    expect(result.current.links.issues.get(remote.id)).toEqual(verified)
    resolve.mockResolvedValueOnce({ kind: 'ok', value: [] })
    await act(async () => result.current.links.openLinks(second))
    expect(result.current.links.issues.has(remote.id)).toBe(false)
    expect(result.current.links.homeLabels?.has(remote.id)).toBe(false)
    expect(result.current.links.homeIssues?.has(remote.id)).toBe(false)
  })

  it('accepts a newer Home editor resolution after the project picker verified the old owner', async () => {
    const entry = { primary: local.id, related: [], source: 'manual' as const, revision: 1, startedAt: 1 }
    const { result, resolve, rerender } = setup([row], true, { entries: { [cardKey]: entry }, blocked: [cardKey] })
    await settled()
    await act(async () => result.current.select(project.id, local))
    const previousCatalog = result.current.catalog
    const destination = { ...local, projectId: other.id, key: 'OPS-10', title: 'Moved while on Home' }
    resolve.mockClear().mockResolvedValueOnce({ kind: 'ok', value: [destination] })

    await act(async () => rerender([row], false))
    expect(result.current.catalog).toBe(previousCatalog)
    expect(result.current.links.homeIssues?.get(local.id)).toEqual(local)
    await act(async () => result.current.links.openLinks(row))
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [local.id])
    expect(result.current.links.issues.get(local.id)).toEqual(destination)
    expect(result.current.links.verified.get(local.id)).toEqual(destination)
    await act(async () => result.current.links.closeLinks())
    expect(result.current.links.homeIssues?.get(local.id)).toEqual(destination)
  })

  it('uses a newer manual choice even if the project picker already confirmed the same UUID', async () => {
    const { result } = setup([outsideRow({ ...row, firstMessage: 'Review the migration' })])
    await settled()
    await act(async () => result.current.select(project.id, local))
    const choice = { ...local, projectId: other.id, key: 'OPS-10', title: 'Verified by the link editor' }
    await act(async () => {
      const saved = await result.current.links.save({ cardKey, primary: local.id, related: [], expectedRevision: 0 }, [choice])
      expect(saved.kind).toBe('ok')
    })
    expect(result.current.links.issues.get(local.id)).toEqual(choice)
    expect(result.current.links.verified.get(local.id)).toEqual(choice)
  })

  it('keeps Home labels through a canceled verification without reusing them for a new account', async () => {
    const second = outsideRow({ id: 'second' })
    const { result, links, resolve } = setup([row, second], false)
    await act(async () => result.current.links.openLinks(row))
    await act(async () => {
      await result.current.links.save({ cardKey, expectedRevision: 0, primary: remote.id, related: [] }, [remote])
      result.current.links.closeLinks()
    })
    const pending = deferred<Read<LinkSnapshot>>()
    links.mockReturnValueOnce(pending.promise)
    await act(async () => result.current.links.openLinks(second))
    expect(result.current.links.scope).toBeUndefined()
    await act(async () => result.current.links.closeLinks())
    expect(result.current.links.issues.get(remote.id)).toEqual(remote)
    const next = { ...scope, userId: crypto.randomUUID() }
    links.mockResolvedValueOnce({ kind: 'ok', value: { scope: next, workspaceSlug: 'example', book: result.current.links.book } })
    await act(async () => result.current.links.openLinks(second))
    await act(async () => pending.resolve({ kind: 'denied', message: 'Access changed' }))
    expect(result.current.links.scope).toEqual(next)
    expect(result.current.links.issues.has(remote.id)).toBe(false)
    expect(result.current.links.homeLabels).toBeUndefined()
    expect(result.current.links.homeIssues?.has(remote.id)).not.toBe(true)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('retains a shared lookup while a second project is pinned', async () => {
    const { result, resolve, saveLinks } = setup()
    const pending = deferred<Read<IssueMatch[]>>()
    resolve.mockReturnValueOnce(pending.promise)
    await settled()
    await act(async () => result.current.select(other.id))
    expect(result.current.projects.map(project => project.id)).toEqual([project.id, other.id])
    // The newly pinned tree supplies local evidence while the already-started lookup is outstanding.
    expect(result.current.links.book.entries[cardKey].primary).toBe(moved.id)
    await act(async () => pending.resolve({ kind: 'ok', value: [moved] }))
    expect(result.current.links.book.entries[cardKey].primary).toBe(moved.id)
    expect(result.current.links.error).toBeNull()
    expect(resolve.mock.calls).toEqual([[scope, ['OPS-7']], [scope, [moved.id]]])
    expect(saveLinks).toHaveBeenCalledOnce()
  })

  it('hides a denied account and refuses to save the old editor’s draft', async () => {
    const { result, resolve, saveLinks } = setup()
    const pending = deferred<Read<IssueMatch[]>>()
    resolve.mockReturnValueOnce(pending.promise)
    await settled()
    const old = result.current.links
    expect(old.issues.get(local.id)).toBeDefined()
    await act(async () => pending.resolve({ kind: 'denied', message: 'Check account' }))
    expect(result.current.links.issues.size).toBe(0)
    expect(result.current.catalog).toBeNull()
    await act(async () => { await old.save({ cardKey, expectedRevision: 0, primary: local.id, related: [] }) })
    expect(saveLinks).not.toHaveBeenCalled()
  })

  it('refreshes the local book for a rekey and preserves a manual unlink over a launch', async () => {
    const launch = { ...row, linear: { ...scope, issueId: local.id, startedAt: 1 } }
    const { result, bridge, links, resolve } = setup([launch])
    const onChange = vi.spyOn(bridge, 'onChange')
    await settled()
    expect(result.current.links.book.entries[cardKey].source).toBe('launch')
    const entries = { [cardKey]: { source: 'manual' as const, startedAt: 1, primary: null, related: [], revision: 1 } }
    links.mockResolvedValueOnce({ kind: 'ok', value: { scope, workspaceSlug: 'example', book: { entries, blocked: [cardKey] } } })
    await act(async () => onChange.mock.calls[0][0]({ kind: 'board' }))
    expect(links).not.toHaveBeenCalled()
    await act(async () => onChange.mock.calls[0][0]({ kind: 'board', rekey: true }))
    expect(links).toHaveBeenCalledExactlyOnceWith(scope)
    expect(result.current.links.book.entries[cardKey].primary).toBeNull()
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [local.id])
  })

  it('deduplicates scoped URLs through repeated session events, and saves only unchanged candidates', async () => {
    const second = { ...row, id: 'other', cardKey: 'claude:other' }
    const { result, rerender, resolve, saveLinks } = setup([row, second])
    const pending = deferred<Read<IssueMatch[]>>()
    resolve.mockReturnValueOnce(pending.promise)
    await settled()
    rerender([{ ...row, firstMessage: 'Changed' }, { ...second }])
    await settled()
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, ['OPS-7'])
    await act(async () => pending.resolve({ kind: 'ok', value: [remote] }))
    expect(Object.keys(result.current.links.book.entries)).toEqual([second.cardKey])
    expect(result.current.links.issues.get(remote.id)).toEqual(remote)
    expect(saveLinks).toHaveBeenCalledOnce()
  })

  it('does not let pending resolution overwrite a manual primary or an explicit unlink', async () => {
    const { result, resolve, saveLinks, rerender } = setup()
    const pending = deferred<Read<IssueMatch[]>>()
    resolve.mockReturnValueOnce(pending.promise)
    await settled()
    await act(async () => { await result.current.links.save({ cardKey, expectedRevision: 0, primary: local.id, related: [] }) })
    await act(async () => pending.resolve({ kind: 'ok', value: [remote] }))
    expect(result.current.links.book.entries[cardKey].primary).toBe(local.id)
    await act(async () => { await result.current.links.save({ cardKey, expectedRevision: 1, primary: null, related: [] }) })
    rerender([{ ...row, title: 'ENG-10' }])
    await settled()
    expect(result.current.links.book.entries[cardKey].primary).toBeNull()
    expect(saveLinks).toHaveBeenCalledTimes(2)
  })

  it.each(['ok', 'transient'] as const)('reconciles a title changed during an automatic save after a late %s result', async kind => {
    const { result, saveLinks, bridge, rerender } = setup([{ ...row, title: local.key }])
    const pending = deferred<Read<LinkBook>>()
    saveLinks.mockReturnValueOnce(pending.promise)
    await settled()
    expect(saveLinks).toHaveBeenCalledOnce()
    const next = issues.find(issue => issue.key === 'ENG-8')!
    await bridge.sessions.rename({ type: 'outside', id: row.id }, next.key)
    rerender([{ ...row, title: next.key }])
    const old = { source: 'title' as const, startedAt: 1, revision: 1, primary: local.id, related: [] }
    await act(async () => pending.resolve(kind === 'ok'
      ? { kind, value: { entries: { [cardKey]: old }, blocked: [cardKey] } }
      : { kind, message: 'Candidate changed' }))
    expect(result.current.links.book.entries[cardKey]?.primary).toBe(next.id)
    expect(saveLinks).toHaveBeenCalledTimes(2)
    rerender([{ ...row, title: local.key }])
    await settled()
    expect(result.current.links.book.entries[cardKey].primary).toBe(next.id)
    expect(saveLinks).toHaveBeenCalledTimes(2)
  })

  it('waits for a delayed rename after a candidate conflict while continuing to reconcile other cards', async () => {
    const first = { ...row, title: local.key }
    const second = outsideRow({ id: 'second', title: 'ENG-12' })
    const { result, saveLinks, bridge, links, rerender } = setup([first, second])
    const pending = deferred<Read<LinkBook>>()
    saveLinks.mockReturnValueOnce(pending.promise)
    await settled()
    const next = issues.find(issue => issue.key === 'ENG-8')!
    await bridge.sessions.rename({ type: 'outside', id: row.id }, next.key)
    await act(async () => pending.resolve({ kind: 'transient', message: 'Candidate changed', candidateConflicts: [cardKey] }))
    expect(result.current.links.error).toBeNull()
    expect(result.current.links.book.entries[second.cardKey]?.source).toBe('title')
    expect(result.current.links.book.entries[cardKey]).toBeUndefined()
    rerender([{ ...first, needsYou: true }, second])
    await settled()
    expect(saveLinks).toHaveBeenCalledTimes(2)
    expect(links).not.toHaveBeenCalled()
    rerender([{ ...first, title: next.key }, second])
    await settled()
    expect(result.current.links.book.entries[cardKey]?.primary).toBe(next.id)
    expect(saveLinks).toHaveBeenCalledTimes(3)
  })

  it('saves a manual choice against the new revision if inference was already committing', async () => {
    const { result, saveLinks } = setup([{ ...row, title: local.key }])
    const pending = deferred<Read<LinkBook>>()
    saveLinks.mockReturnValueOnce(pending.promise)
    await settled()
    expect(saveLinks).toHaveBeenCalledOnce()
    const automatic = { source: 'title' as const, startedAt: 1, revision: 1, primary: local.id, related: [] }
    const manual = { ...automatic, source: 'manual' as const, revision: 2, primary: remote.id }
    saveLinks.mockResolvedValueOnce({ kind: 'ok', value: { entries: { [cardKey]: manual }, blocked: [cardKey] } })
    await act(async () => {
      const saving = result.current.links.save({ cardKey, expectedRevision: 0, primary: remote.id, related: [] })
      pending.resolve({ kind: 'ok', value: { entries: { [cardKey]: automatic }, blocked: [cardKey] } })
      await saving
    })
    expect(saveLinks).toHaveBeenLastCalledWith(scope, [{ cardKey, expectedRevision: 1, primary: remote.id, related: [], source: 'manual' }])
    expect(result.current.links.book.entries[cardKey]).toEqual(manual)
  })

  it('discards an old project result even when the same key exists after an account switch', async () => {
    const { bridge, result, resolve, saveLinks } = setup()
    const pending = deferred<Read<IssueMatch[]>>()
    resolve.mockReturnValueOnce(pending.promise)
    await settled()
    const otherScope = { ...scope, userId: crypto.randomUUID() }
    vi.spyOn(bridge.linear, 'catalog').mockResolvedValueOnce({
      kind: 'ok', value: { ...catalog, scope: otherScope, workspaceSlug: 'different', book: { entries: {}, blocked: [] } },
    })
    await act(async () => result.current.refresh())
    await act(async () => pending.resolve({ kind: 'ok', value: [remote] }))
    expect(result.current.links.scope).toEqual(otherScope)
    expect(result.current.links.issues.has(remote.id)).toBe(false)
    expect(saveLinks).not.toHaveBeenCalledWith(otherScope, expect.anything())
    expect(saveLinks).not.toHaveBeenCalled()
  })

  it('rechecks a standalone primary by UUID after a project move without repeating it on session activity', async () => {
    const entries = { [cardKey]: { source: 'title' as const, startedAt: 1, revision: 1, primary: local.id, related: [] } }
    const { result, bridge, resolve, saveLinks, rerender } = setup([row], true, { entries, blocked: [cardKey] })
    await settled()
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [local.id])
    resolve.mockClear()
    const moved = { ...local, key: 'MOVED-8', projectId: other.id }
    vi.spyOn(bridge.linear, 'issues').mockResolvedValueOnce({ kind: 'ok', value: issues.filter(issue => issue.id !== local.id) })
    resolve.mockResolvedValueOnce({ kind: 'ok', value: [moved] })
    await act(async () => result.current.refresh())
    rerender([{ ...row, title: 'A new title' }])
    await settled()
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [local.id])
    expect(result.current.links.issues.get(local.id)).toEqual(moved)
    expect(result.current.links.book.entries).toEqual(entries)
    expect(saveLinks).not.toHaveBeenCalled()
  })

  it('rechecks outside primaries by UUID for visible related issues and hides inaccessible metadata without promotion', async () => {
    const entries = { [cardKey]: { source: 'manual' as const, startedAt: 1, revision: 1, primary: remote.id, related: [local.id] } }
    const { result, resolve, saveLinks } = setup([row], true, { entries, blocked: [cardKey] })
    resolve.mockResolvedValueOnce({ kind: 'ok', value: [remote] })
    await settled()
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [remote.id])
    expect(result.current.links.issues.get(remote.id)).toEqual(remote)
    resolve.mockResolvedValueOnce({ kind: 'transient', message: 'Retry' })
    await act(async () => result.current.refresh())
    expect(result.current.links.error?.kind).toBe('transient')
    expect(result.current.links.book.entries).toEqual(entries)
    const moved = { ...remote, key: 'OTHER-2', projectId: crypto.randomUUID() }
    resolve.mockResolvedValueOnce({ kind: 'ok', value: [moved] })
    await act(async () => result.current.links.retry())
    expect(result.current.links.issues.get(remote.id)).toEqual(moved)
    resolve.mockResolvedValueOnce({ kind: 'ok', value: [] })
    await act(async () => result.current.refresh())
    expect(result.current.links.issues.has(remote.id)).toBe(false)
    expect(result.current.links.book.entries).toEqual(entries)
    expect(saveLinks).not.toHaveBeenCalled()
  })
})
