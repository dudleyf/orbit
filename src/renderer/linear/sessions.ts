import { oneRowPerCard, pinnedOnBoard } from '../../shared/board'
import type { Catalog, Scope } from '../../shared/linear'
import { isLinkRoot, type LinkBook } from '../../shared/linearLinks'
import type { Counts } from '../../shared/linearTree'
import { activityAt, sessionFamilies, sessionPlacement, type Placement, type SessionFamily } from '../../shared/outside'
import type { BoardLayout, OutsideRow } from '../../shared/types'
import type { LinearLinks } from './useLinearLinks'

type OrderedFamily = SessionFamily & { startedAt: number }
export type Cards = { live: OrderedFamily[]; idle: OrderedFamily[]; earlier: OutsideRow[] }
export type RelatedSession = {
  family: SessionFamily
  primaryKey: string | null
  state: 'working' | 'needs_you' | 'idle' | 'earlier'
}
export type IssueSessions = {
  activity: Map<string, Counts>
  byIssue: Map<string, Cards>
  relatedByIssue: Map<string, RelatedSession[]>
  projectCards: Cards
  projectActivity: Counts
}

/** Keep launch order across status changes within the given priority. */
export function visibleSessions({ live, idle }: Cards, waitingFirst = false): SessionFamily[] {
  const priority = (family: OrderedFamily) => Number(waitingFirst && family.placement.column === 'needs_you')
  return [...live, ...idle].sort((a, b) => priority(b) - priority(a) || a.startedAt - b.startedAt || a.row.id.localeCompare(b.row.id))
}

/** A linked root owns its side sessions by parent ID, at any depth. */
function linkedFamilies(roots: OutsideRow[], rows: OutsideRow[], layout: BoardLayout, now: number) {
  const children = new Map<string, OutsideRow[]>()
  for (const row of rows) {
    if (!row.parentId || row.linear) continue
    const siblings = children.get(row.parentId) ?? []
    siblings.push(row)
    children.set(row.parentId, siblings)
  }
  const members = [...roots]
  for (const row of members) {
    for (const child of children.get(row.id) ?? []) members.push(child)
  }

  // Check activity before Home drops old records. A background loop can still be running.
  // Children come last, so this reverse walk keeps the whole path from each active member to its root.
  const keep = new Set<string>()
  for (let i = members.length - 1; i >= 0; i--) {
    const row = members[i]
    const column = sessionPlacement(row, now, true)?.column
    if (column === 'needs_you' || column === 'working') keep.add(row.id)
    if (row.parentId && keep.has(row.id)) keep.add(row.parentId)
  }
  const pinned = pinnedOnBoard(layout)
  const families = sessionFamilies(members, now, row => pinned(row) || keep.has(row.id))
  return new Map(families.map(family => [family.row.id, family]))
}

const previous: Placement = { column: 'previous', background: 0, unseen: false, done: false }
const emptyCards = (): Cards => ({ live: [], idle: [], earlier: [] })

type SessionLinks = Pick<LinearLinks, 'scope' | 'book' | 'issues'>
export type StackSessions = {
  byProject: Map<string, IssueSessions>
  totals: Map<string, Counts>
  active: Set<string>
  working: Set<string>
}

const emptyCounts = (): Counts => ({ waiting: 0, working: 0 })
export const emptySessions = (): IssueSessions => ({
  activity: new Map(), byIssue: new Map(), relatedByIssue: new Map(), projectCards: emptyCards(),
  projectActivity: emptyCounts(),
})

function verified(scope: Scope | undefined, links: SessionLinks) {
  return scope && links.scope?.workspaceId === scope.workspaceId && links.scope.userId === scope.userId
}

function* sessionEntries(rows: OutsideRow[], layout: BoardLayout, now: number, { entries }: LinkBook) {
  const retained = oneRowPerCard(rows)
  // The verified book includes launches and explicit unlinks. Never fall back to a receipt over an unlink.
  const roots = retained.filter(row => {
    const entry = entries[row.cardKey]
    return isLinkRoot(row) && (entry?.primary || entry?.directProjectId)
  })
    .sort((a, b) => entries[a.cardKey].startedAt - entries[b.cardKey].startedAt || a.id.localeCompare(b.id))
  if (!roots.length) return
  const families = linkedFamilies(roots, retained, layout, now)

  // Start from retained roots so a family missing from Home still has exactly one entry in Earlier sessions.
  for (const row of roots) {
    const entry = entries[row.cardKey]
    const { startedAt } = entry
    const original = families.get(row.id)
    const family: OrderedFamily = original ? { ...original, startedAt } : {
      row, startedAt, at: Date.parse(activityAt(row)), placement: previous, ownPlacement: previous, children: [], waitingOn: null,
    }
    const { column, done } = family.placement
    const state: RelatedSession['state'] = done || column === 'previous' ? 'earlier' : column === 'recent' ? 'idle' : column
    yield { entry, family, state }
  }
}

function addRelated(sessions: IssueSessions, target: string, reference: RelatedSession) {
  const references = sessions.relatedByIssue.get(target) ?? []
  references.push(reference)
  sessions.relatedByIssue.set(target, references)
}

function addSession(sessions: IssueSessions, issueId: string | null, family: OrderedFamily, state: RelatedSession['state']) {
  const cards = issueId ? sessions.byIssue.get(issueId) ?? emptyCards() : sessions.projectCards
  if (issueId) sessions.byIssue.set(issueId, cards)
  if (state === 'earlier') {
    cards.earlier.push(family.row)
  } else if (state === 'idle') {
    cards.idle.push(family)
  } else {
    cards.live.push(family)
    const counts = issueId ? sessions.activity.get(issueId) ?? emptyCounts() : sessions.projectActivity
    const kind = state === 'needs_you' ? 'waiting' : 'working'
    counts[kind]++
    if (issueId) sessions.activity.set(issueId, counts)
    return kind
  }
}

export function stackSessions(catalog: Catalog, rows: OutsideRow[], layout: BoardLayout, now: number, links: SessionLinks): StackSessions {
  const result: StackSessions = { byProject: new Map(), totals: new Map(), active: new Set(), working: new Set() }
  if (!verified(catalog.scope, links)) return result

  const projects = new Map(catalog.projects.map(project => [project.id, project]))
  const sessionsFor = (projectId: string) => {
    const sessions = result.byProject.get(projectId) ?? emptySessions()
    result.byProject.set(projectId, sessions)
    return sessions
  }

  for (const { entry: { primary, directProjectId, related }, family, state } of sessionEntries(rows, layout, now, links.book)) {
    const issue = primary ? links.issues.get(primary) : undefined
    const direct = !primary && directProjectId ? projects.get(directProjectId) : undefined
    const projectId = issue?.projectId ?? direct?.id
    for (const target of related) {
      const destination = links.issues.get(target)?.projectId
      if (destination && projects.has(destination)) {
        addRelated(sessionsFor(destination), target, { family, primaryKey: issue?.key ?? direct?.key ?? null, state })
      }
    }
    if (!projectId || !projects.has(projectId)) continue
    const sessions = sessionsFor(projectId)
    const kind = addSession(sessions, primary, family, state)
    if (!kind) continue
    const counts = result.totals.get(projectId) ?? emptyCounts()
    counts[kind]++
    result.totals.set(projectId, counts)
    result.active.add(projectId)
    if (kind === 'working') result.working.add(projectId)
  }
  return result
}
