import { describe, expect, it } from 'vitest'
import { EMPTY_LAYOUT } from '../../../src/shared/board'
import type { Issue, IssueMatch, Link } from '../../../src/shared/linear'
import type { LinkBook, LinkEntry } from '../../../src/shared/linearLinks'
import { familyOpens, RECENT_MS } from '../../../src/shared/outside'
import type { OutsideRow } from '../../../src/shared/types'
import { emptySessions, stackSessions, visibleSessions } from '../../../src/renderer/linear/sessions'
import { withLaunchLinks } from '../../../src/renderer/linear/linkDiscovery'
import { fakeJobs } from '../../fakeJobs'
import { outsideRow } from '../helpers'

const now = Date.parse('2026-12-14T12:00:00Z')
const at = (days: number) => new Date(now - days * RECENT_MS).toISOString()
const scope = { workspaceId: 'workspace', userId: 'user' }
const issueId = 'uuid-1'
const issue: Issue = {
  id: issueId, key: 'ENG-1', title: 'Update the API', projectId: 'project', parent: null,
  url: 'https://linear.app/example/issue/ENG-1', status: 'Todo', statusType: 'unstarted',
}
const working = { lastTurn: 'in_progress', processRunning: true } as const
const waiting = { needsYou: true, waitingReason: 'approval' } as const
const row = (id: string, fields: Partial<OutsideRow> = {}) =>
  outsideRow({ id, kind: 'run', lastActivityAt: at(0), ...fields })
const linked = (id: string, fields: Partial<OutsideRow> = {}, link: Partial<Extract<Link, { issueId: string }>> = {}) =>
  row(id, { ...fields, linear: { ...scope, issueId, startedAt: now, ...link } })
const snapshot = (rows: OutsideRow[], known: IssueMatch[], entries: LinkBook['entries'] = {}, identity = scope) => ({
  scope: identity, issues: new Map(known.map(issue => [issue.id, issue])),
  book: withLaunchLinks({ entries, blocked: Object.keys(entries) }, identity, rows),
})
const catalogFor = (known: IssueMatch[], identity = scope) => ({
  scope: identity,
  projects: [...new Set(known.flatMap(issue => issue.projectId ? [issue.projectId] : []))]
    .map(id => ({ id, name: id, key: id })),
})
const stack = (rows: OutsideRow[], known: IssueMatch[], entries: LinkBook['entries'] = {}) =>
  stackSessions(catalogFor(known), rows, EMPTY_LAYOUT, now, snapshot(rows, known, entries))
const project = (rows: OutsideRow[], issues = [issue], entries: LinkBook['entries'] = {}, known: IssueMatch[] = issues) =>
  stack(rows, known, entries).byProject.get(issues[0]?.projectId ?? issue.projectId) ?? emptySessions()
const manual = (primary: string | null, related: string[] = []): LinkEntry =>
  ({ primary, related, source: 'manual', startedAt: now - 100, revision: 1 })

describe('stackSessions', () => {
  it('a waiting child counts only at the direct project', () => {
    const aProject = { id: issue.projectId, key: 'P-ENG-1', name: 'A' }
    const bProject = { id: 'other', key: 'P-OPS-2', name: 'B' }
    const remote = { ...issue, id: 'related', projectId: bProject.id }
    const relatedId = remote.id
    const root = row('root', working)
    const child = row('child', { parentId: root.id, lastActivityAt: at(31) })
    const grandchild = row('grandchild', { parentId: child.id, ...waiting })
    const rows = [root, child, grandchild]
    const links = snapshot(rows, [issue, remote], { [root.cardKey]: { ...manual(null, [relatedId]), directProjectId: aProject.id } })
    const projects = [aProject, bProject]
    const index = stackSessions({ scope, projects }, rows, EMPTY_LAYOUT, now, links)
    expect([...index.active]).toEqual([aProject.id])
    expect(index.working.size).toBe(0)
    expect(index.totals.get(aProject.id)).toEqual({ working: 0, waiting: 1 })
    expect(index.byProject.get(bProject.id)?.activity.size ?? 0).toBe(0)
    expect(familyOpens(index.byProject.get(bProject.id)!.relatedByIssue.get(relatedId)![0].family)).toBe(grandchild)
    const a = index.byProject.get(aProject.id)!
    const b = index.byProject.get(bProject.id)!

    expect(a.projectActivity).toEqual({ working: 0, waiting: 1 })
    expect(b.activity.has(relatedId)).toBe(false)
    expect(familyOpens(b.relatedByIssue.get(relatedId)![0].family).id).toBe(grandchild.id)
    expect(b.relatedByIssue.get(relatedId)![0].primaryKey).toBe(aProject.key)
    expect(a.activity.size).toBe(0)
    expect(a.projectCards.live.map(family => family.row.id)).toEqual([root.id])
    expect(b.projectCards.live).toEqual([])
    expect(b.projectActivity).toEqual({ working: 0, waiting: 0 })

    const unavailable = stackSessions({ scope, projects: [bProject] }, rows, EMPTY_LAYOUT, now, links).byProject.get(bProject.id)!
    expect(unavailable.projectCards.live).toEqual([])
    expect(unavailable.relatedByIssue.get(relatedId)![0].primaryKey).toBeNull()
    for (const foreign of [{ ...scope, userId: 'elsewhere' }, { ...scope, workspaceId: 'elsewhere' }]) {
      const hidden = stackSessions({ scope: foreign, projects }, rows, EMPTY_LAYOUT, now, links)
      expect(hidden.byProject.size).toBe(0)
    }
  })

  it('projects a waiting family once with references in the same and a different project', () => {
    const primaryId = issue.id
    const sibling = { ...issue, id: 'sibling', key: 'ENG-2' }
    const remote = { ...issue, id: 'remote', key: 'OPS-3', projectId: 'other' }
    const relatedId = remote.id
    const native = row('native', { kind: 'outside', provider: 'codex', lastActivityAt: at(31) })
    const run = row('run', { provider: 'codex', cardKey: native.cardKey, ...working })
    const child = row('child', { parentId: native.id, lastActivityAt: at(31) })
    const grandchild = row('grandchild', { parentId: child.id, ...waiting })
    const rows = [native, child, run, grandchild]
    const entries = { [native.cardKey]: manual(primaryId, [sibling.id, relatedId]) }
    const primary = project(rows, [issue, sibling], entries)
    const other = project(rows, [remote], entries, [issue, remote])
    expect(primary.activity.get(primaryId)).toEqual({ working: 0, waiting: 1 })
    expect(other.activity.has(relatedId)).toBe(false)
    expect(stack(rows, [issue, sibling, remote], entries).working.size).toBe(0)
    expect(familyOpens(other.relatedByIssue.get(relatedId)![0].family).id).toBe(grandchild.id)
    expect(other.byIssue.size).toBe(0)
    expect([...primary.byIssue.keys()]).toEqual([primaryId])
    expect([...primary.relatedByIssue.keys()]).toEqual([sibling.id])
    const card = primary.byIssue.get(primaryId)!.live[0]
    expect(card.row).toBe(run)
    expect(primary.relatedByIssue.get(sibling.id)![0].family).toBe(card)
    expect(other.relatedByIssue.get(relatedId)![0]).toMatchObject({ primaryKey: issue.key, state: 'needs_you' })
  })

  it('orders inferred cards alongside launches and respects manual changes, unlinks and account boundaries', () => {
    const original = linked('launched', working)
    const inferred = row('inferred')
    const rows = [original, inferred]
    const entries = { [inferred.cardKey]: { ...manual(issueId), source: 'title' as const } }
    expect(visibleSessions(project(rows, [issue], entries).byIssue.get(issueId)!).map(f => f.row.id)).toEqual(['inferred', 'launched'])
    const changed = { [original.cardKey]: manual('new', [issueId]) }
    const moved = { ...issue, id: 'new', key: 'NEW-2', projectId: 'destination' }
    const view = project(rows, [issue], changed, [issue, moved])
    expect(view.byIssue.size).toBe(0)
    expect(stack(rows, [issue, moved], changed).working).toEqual(new Set([moved.projectId]))
    expect(view.relatedByIssue.get(issueId)![0]).toMatchObject({ primaryKey: moved.key, state: 'working' })
    const noProject = stack(rows, [issue, { ...moved, projectId: null }], changed)
    expect(noProject.working.size).toBe(0)
    const unavailable = project(rows, [issue], changed)
    expect(unavailable.relatedByIssue.get(issueId)![0].primaryKey).toBeNull()
    expect(unavailable.activity.size).toBe(0)
    const unlinked = project(rows, [issue], { [original.cardKey]: manual(null) })
    expect(unlinked.byIssue.size + unlinked.relatedByIssue.size).toBe(0)
    for (const foreign of [{ ...scope, userId: 'other' }, { ...scope, workspaceId: 'other' }]) {
      const hidden = stackSessions(catalogFor([issue, moved], foreign), rows, EMPTY_LAYOUT, now, snapshot(rows, [issue, moved], changed))
      expect(hidden.byProject.size).toBe(0)
      expect(hidden.working.size).toBe(0)
    }
    expect(original.linear?.issueId).toBe(issueId)
  })

  it('finds working issues across projects even before choosing one, using the same family status as the cards', () => {
    const rows = [
      linked('idle'),
      linked('waiting', waiting),
      linked('other', working, { userId: 'elsewhere' }),
      linked('parent', {}, { issueId: 'remote' }),
      row('worker', { parentId: 'parent', ...working }),
      linked('second', working, { issueId: 'remote' }),
      row('mention', { ...working, title: 'ENG-1' }),
    ]
    const known = [issue, { ...issue, id: 'remote', projectId: 'other' }]
    const index = stack(rows, known)
    expect(index.working).toEqual(new Set(['other']))
    const selected = index.byProject.get(issue.projectId)!
    expect(selected.byIssue.has('remote')).toBe(false)
    expect(selected.activity.get(issueId)).toEqual({ waiting: 1, working: 0 })
    expect(stack(rows.slice(0, 5), known).working).toEqual(new Set(['other']))
    expect(stack(rows.slice(0, 4), known).working.size).toBe(0)
  })

  it('counts one waiting family and one separate worker across providers, keeping the run over its native row', () => {
    const parent = linked('parent', working, { startedAt: now - 1 })
    const native = row('native', { kind: 'outside', cardKey: parent.cardKey })
    const child = row('child', { parentId: native.id, ...waiting })
    const other = linked('other', { provider: 'codex', jobs: fakeJobs(2) })
    const view = project([native, other, child, parent])
    const { live, idle, earlier } = view.byIssue.get(issueId)!

    expect(view.activity.get(issueId)).toEqual({ working: 1, waiting: 1 })
    expect(live.map(f => f.row.id)).toEqual([parent.id, other.id])
    const [waitingFamily, background] = live
    expect(waitingFamily.placement).toMatchObject({ column: 'needs_you', reason: 'approval' })
    expect(familyOpens(waitingFamily).id).toBe(child.id)
    expect(background.placement).toMatchObject({ column: 'working', background: 2 })
    expect(idle).toEqual([])
    expect(earlier).toEqual([])
    expect(child.parentId).toBe(native.id)
  })

  it('requires the current workspace, account and issue UUID even when the same key or issue text appears elsewhere', () => {
    const mine = linked('mine', working)
    const rows = [
      mine,
      linked('other-account', working, { userId: 'someone-else' }),
      linked('other-workspace', waiting, { workspaceId: 'elsewhere' }),
      linked('another-issue', { ...waiting, title: issue.key }, { issueId: 'uuid-2' }),
      row('mention', { ...working, title: issue.key, firstMessage: issue.url }),
      row('side', { ...waiting, parentId: 'mention' }),
      linked('foreign-child', { ...waiting, parentId: mine.id }, { userId: 'someone-else' }),
    ]
    const view = project(rows)
    expect([...view.byIssue.keys()]).toEqual([issueId])
    expect(view.byIssue.get(issueId)!.live.map(f => f.row.id)).toEqual([mine.id])
    expect(view.activity).toEqual(new Map([[issueId, { working: 1, waiting: 0 }]]))
    const identity = { ...scope, workspaceId: 'elsewhere' }
    const catalog = { scope, projects: [{ id: issue.projectId, key: 'P-ENG-1', name: 'A' }] }
    const inaccessible = { ...issue, id: 'uuid-2', projectId: 'inaccessible' }
    const index = stackSessions(catalog, rows, EMPTY_LAYOUT, now, snapshot(rows, [issue, inaccessible]))
    expect(index.totals.get(issue.projectId)).toEqual({ working: 1, waiting: 0 })
    expect(index.byProject.get(issue.projectId)!.byIssue.get(issueId)!.live.map(family => family.row.id)).toEqual([mine.id])
    expect(index.byProject.has(inaccessible.projectId)).toBe(false)
    expect(stackSessions(catalog, rows, EMPTY_LAYOUT, now, snapshot(rows, [issue], {}, identity)).active.size).toBe(0)
    const other = stackSessions(catalogFor([issue], identity), rows, EMPTY_LAYOUT, now, snapshot(rows, [issue], {}, identity)).byProject.get(issue.projectId)!
    expect(other.byIssue.get(issueId)!.live.map(f => f.row.id)).toEqual(['other-workspace'])
  })

  it('follows a moved issue only in its current project, even through a rename', () => {
    const rows = [linked('mine', working)]
    const moved = { ...issue, key: 'API-5', projectId: 'destination' }
    expect(project(rows, [{ ...issue, id: 'different' }]).byIssue.has(issueId)).toBe(false)
    expect(project(rows, [moved]).byIssue.get(issueId)!.live.map(f => f.row.id)).toEqual(['mine'])
  })

  it('folds done and previous families once, honoring a Home group pin for idle work', () => {
    const done = linked('done', { markedDoneAt: at(0) })
    const previous = linked('previous', { lastActivityAt: at(2) })
    const child = row('side', { parentId: previous.id, lastActivityAt: at(2) })
    const pinned = linked('pinned', { lastActivityAt: at(31) })
    const layout = {
      groups: [{ id: 'g', label: 'Pinned' }], groupOf: { [pinned.cardKey]: 'g' }, pinned: [done.cardKey, 'group:g'],
    }
    const rows = [child, pinned, previous, done]
    const view = stackSessions(catalogFor([issue]), rows, layout, now, snapshot(rows, [issue])).byProject.get(issue.projectId)!
    const cards = view.byIssue.get(issueId)!
    expect(cards.earlier.map(r => r.id)).toEqual([done.id, previous.id])
    expect(cards.idle.map(f => f.row.id)).toEqual([pinned.id])
    expect(cards.live).toEqual([])
  })

  it('resumes a session after 31 days without a second card', () => {
    const old = linked('old', { lastActivityAt: at(31) }, { startedAt: now - 31 * RECENT_MS })
    const before = project([old]).byIssue.get(issueId)!
    expect(before.earlier.map(r => r.id)).toEqual([old.id])
    expect(visibleSessions(before)).toEqual([])
    const resumed = { ...old, ...working, lastActivityAt: at(0), recordActivityAt: at(0) }
    const after = project([resumed]).byIssue.get(issueId)!
    expect(after.earlier).toEqual([])
    expect(after.live.map(f => f.row.id)).toEqual([old.id])
    expect(after.idle).toEqual([])
  })

  it('counts a still-running background loop on an old session until the loop expires', () => {
    const loop = linked('loop', {
      lastActivityAt: at(31),
      jobs: [{ id: 'job', kind: 'loop', name: 'Check', startedAt: at(31), activity: null, until: at(-1) }],
    })
    expect(project([loop]).activity.get(issueId)).toEqual({ working: 1, waiting: 0 })
    const expired = stackSessions(catalogFor([issue]), [loop], EMPTY_LAYOUT, now + RECENT_MS, snapshot([loop], [issue])).byProject.get(issue.projectId)!
    expect(expired.byIssue.get(issueId)!.earlier).toEqual([loop])
  })

  it('keeps aged ancestors for working or waiting grandchildren until activity stops', () => {
    const root = linked('root', { lastActivityAt: at(31) })
    const side = row('side', { parentId: root.id, lastActivityAt: at(31) })
    const child = row('child', { parentId: side.id, ...working })
    const live = project([child, side, root])
    expect(live.activity.get(issueId)).toEqual({ working: 1, waiting: 0 })
    expect(live.byIssue.get(issueId)!.live[0].row.id).toBe(root.id)
    const needsYou = project([root, { ...child, ...waiting }, side])
    expect(needsYou.activity.get(issueId)).toEqual({ working: 0, waiting: 1 })
    const cards = needsYou.byIssue.get(issueId)!
    expect(familyOpens(cards.live[0]).id).toBe(child.id)
    expect(cards.earlier).toEqual([])
    const stale = row(child.id, { parentId: side.id, ...waiting, lastActivityAt: at(2) })
    expect(project([root, side, stale]).byIssue.get(issueId)!.earlier).toEqual([root])
  })

  it('orders live and idle cards together by launch time and run ID through status and activity changes', () => {
    const first = linked('z', { lastActivityAt: at(0.5) }, { startedAt: now - 2 * RECENT_MS })
    const second = linked('a', working, { startedAt: now - RECENT_MS })
    const third = linked('b', { lastActivityAt: at(0.25) }, { startedAt: now - RECENT_MS })
    const before = project([third, second, first]).byIssue.get(issueId)!
    const after = project([
      { ...first, ...working, lastActivityAt: at(0), recordActivityAt: at(0) },
      { ...third, ...waiting },
      { ...second, lastTurn: 'completed' },
    ]).byIssue.get(issueId)!
    expect(visibleSessions(before).map(f => f.row.id)).toEqual(['z', 'a', 'b'])
    expect(visibleSessions(after).map(f => f.row.id)).toEqual(['z', 'a', 'b'])
    expect(after.live.map(f => f.row.id)).toEqual(['z', 'b'])
    expect(after.idle.map(f => f.row.id)).toEqual(['a'])
  })
})
