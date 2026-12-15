import { oneRowPerCard, pinnedOnBoard } from '../../shared/board'
import type { Issue, Scope } from '../../shared/linear'
import { sessionFamilies, sessionPlacement, type SessionFamily } from '../../shared/outside'
import type { BoardLayout, OutsideRow } from '../../shared/types'
import type { Counts } from './tree'

type Cards = { live: SessionFamily[]; idle: SessionFamily[]; earlier: OutsideRow[] }
export type IssueSessions = {
  activity: Map<string, Counts>
  byIssue: Map<string, Cards>
  /** Across the signed-in workspace, including before a project is chosen. */
  workingIssues: Set<string>
}

function launchOrder(a: OutsideRow, b: OutsideRow): number {
  return a.linear!.startedAt - b.linear!.startedAt || a.id.localeCompare(b.id)
}

/** Keep each card in its launch position when it moves between live and compact idle presentation. */
export function visibleSessions({ live, idle }: Cards): SessionFamily[] {
  return [...live, ...idle].sort((a, b) => launchOrder(a.row, b.row))
}

/** Only a Linear launch can be a root. Its side sessions belong by parent ID, at any depth. */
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

export function issueSessions(scope: Scope, issues: Issue[], rows: OutsideRow[], layout: BoardLayout, now: number): IssueSessions {
  const activity = new Map<string, Counts>()
  const byIssue = new Map<string, Cards>()
  const workingIssues = new Set<string>()
  const issueIds = new Set(issues.map(issue => issue.id))
  const retained = oneRowPerCard(rows)
  const roots = retained.filter(({ parentId, linear }) =>
    !parentId && linear && linear.workspaceId === scope.workspaceId && linear.userId === scope.userId
  ).sort(launchOrder)
  if (!roots.length) return { activity, byIssue, workingIssues }
  const families = linkedFamilies(roots, retained, layout, now)

  // Start from retained roots so a family missing from Home still has exactly one entry in Earlier sessions.
  for (const row of roots) {
    const id = row.linear!.issueId
    const family = families.get(row.id)
    if (family?.placement.column === 'working' && !family.placement.done) workingIssues.add(id)
    if (!issueIds.has(id)) continue
    const cards = byIssue.get(id) ?? { live: [], idle: [], earlier: [] }
    byIssue.set(id, cards)
    if (!family || family.placement.done || family.placement.column === 'previous') {
      cards.earlier.push(row)
    } else if (family.placement.column === 'recent') {
      cards.idle.push(family)
    } else {
      cards.live.push(family)
      const counts = activity.get(id) ?? { waiting: 0, working: 0 }
      if (family.placement.column === 'needs_you') counts.waiting++
      else counts.working++
      activity.set(id, counts)
    }
  }
  return { activity, byIssue, workingIssues }
}
