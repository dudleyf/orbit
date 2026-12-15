import { oneRowPerCard, pinnedOnBoard } from '../../shared/board'
import type { Issue, Scope } from '../../shared/linear'
import { isLinkRoot } from '../../shared/linearLinks'
import { activityAt, sessionFamilies, sessionPlacement, type Placement, type SessionFamily } from '../../shared/outside'
import type { BoardLayout, OutsideRow } from '../../shared/types'
import type { Counts } from './tree'
import type { LinearLinks } from './useLinearLinks'

type OrderedFamily = SessionFamily & { startedAt: number }
type Cards = { live: OrderedFamily[]; idle: OrderedFamily[]; earlier: OutsideRow[] }
export type RelatedSession = {
  family: SessionFamily
  primaryKey: string | null
  state: 'working' | 'needs_you' | 'idle' | 'earlier'
}
export type IssueSessions = {
  activity: Map<string, Counts>
  byIssue: Map<string, Cards>
  relatedByIssue: Map<string, RelatedSession[]>
  /** Across the signed-in workspace, including before a project is chosen. */
  workingIssues: Set<string>
}

/** Keep each card in its launch position when it moves between live and compact idle presentation. */
export function visibleSessions({ live, idle }: Cards): SessionFamily[] {
  return [...live, ...idle].sort((a, b) => a.startedAt - b.startedAt || a.row.id.localeCompare(b.row.id))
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

export function issueSessions(scope: Scope | undefined, issues: Issue[], rows: OutsideRow[], layout: BoardLayout, now: number,
  links: Pick<LinearLinks, 'scope' | 'book' | 'issues'>): IssueSessions {
  const result: IssueSessions = { activity: new Map(), byIssue: new Map(), relatedByIssue: new Map(), workingIssues: new Set() }
  if (!scope || links.scope?.workspaceId !== scope.workspaceId || links.scope.userId !== scope.userId) return result
  const { activity, byIssue, relatedByIssue, workingIssues } = result
  const { entries } = links.book
  const issueIds = new Set(issues.map(issue => issue.id))
  const retained = oneRowPerCard(rows)
  // The verified book includes launches and explicit unlinks. Never fall back to a receipt over an unlink.
  const roots = retained.filter(row => isLinkRoot(row) && entries[row.cardKey]?.primary)
    .sort((a, b) => entries[a.cardKey].startedAt - entries[b.cardKey].startedAt || a.id.localeCompare(b.id))
  if (!roots.length) return result
  const families = linkedFamilies(roots, retained, layout, now)

  // Start from retained roots so a family missing from Home still has exactly one entry in Earlier sessions.
  for (const row of roots) {
    const { primary, related, startedAt } = entries[row.cardKey]
    const id = primary!
    const issue = links.issues.get(id)
    const original = families.get(row.id)
    const family: OrderedFamily = original ? { ...original, startedAt } : {
      row, startedAt, at: Date.parse(activityAt(row)), placement: previous, ownPlacement: previous, children: [], waitingOn: null,
    }
    const { column, done } = family.placement
    const state = done || column === 'previous' ? 'earlier' : column === 'recent' ? 'idle' : column
    if (state === 'working' && issue?.projectId) workingIssues.add(id)
    for (const target of related) {
      if (!issueIds.has(target)) continue
      const references = relatedByIssue.get(target) ?? []
      references.push({ family, primaryKey: issue?.key ?? null, state })
      relatedByIssue.set(target, references)
    }
    if (!issueIds.has(id)) continue
    const cards = byIssue.get(id) ?? { live: [], idle: [], earlier: [] }
    byIssue.set(id, cards)
    if (state === 'earlier') {
      cards.earlier.push(row)
    } else if (state === 'idle') {
      cards.idle.push(family)
    } else {
      cards.live.push(family)
      const counts = activity.get(id) ?? { waiting: 0, working: 0 }
      if (state === 'needs_you') counts.waiting++
      else counts.working++
      activity.set(id, counts)
    }
  }
  return result
}
