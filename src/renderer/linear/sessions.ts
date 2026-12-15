import { oneRowPerCard, pinnedOnBoard } from '../../shared/board'
import type { Issue, Project, Scope } from '../../shared/linear'
import { isLinkRoot } from '../../shared/linearLinks'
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
  /** Across the signed-in workspace, including before a project is chosen. */
  workingIssues: Set<string>
  workingProjects: Set<string>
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

export function issueSessions(scope: Scope | undefined, issues: Issue[], rows: OutsideRow[], layout: BoardLayout, now: number,
  links: Pick<LinearLinks, 'scope' | 'book' | 'issues'>, projects: Project[], selectedProjectId?: string): IssueSessions {
  const result: IssueSessions = {
    activity: new Map(), byIssue: new Map(), relatedByIssue: new Map(), projectCards: emptyCards(),
    projectActivity: { waiting: 0, working: 0 }, workingIssues: new Set(), workingProjects: new Set(),
  }
  if (!scope || links.scope?.workspaceId !== scope.workspaceId || links.scope.userId !== scope.userId) return result
  const { activity, byIssue, relatedByIssue, projectCards, projectActivity, workingIssues, workingProjects } = result
  const { entries } = links.book
  const issueIds = new Set(issues.map(issue => issue.id))
  const retained = oneRowPerCard(rows)
  // The verified book includes launches and explicit unlinks. Never fall back to a receipt over an unlink.
  const roots = retained.filter(row => {
    const entry = entries[row.cardKey]
    return isLinkRoot(row) && (entry?.primary || entry?.directProjectId)
  })
    .sort((a, b) => entries[a.cardKey].startedAt - entries[b.cardKey].startedAt || a.id.localeCompare(b.id))
  if (!roots.length) return result
  const families = linkedFamilies(roots, retained, layout, now)
  const projectsById = new Map(projects.map(project => [project.id, project]))

  // Start from retained roots so a family missing from Home still has exactly one entry in Earlier sessions.
  for (const row of roots) {
    const { primary, directProjectId, related, startedAt } = entries[row.cardKey]
    const issue = primary ? links.issues.get(primary) : undefined
    const project = !primary && directProjectId ? projectsById.get(directProjectId) : undefined
    const original = families.get(row.id)
    const family: OrderedFamily = original ? { ...original, startedAt } : {
      row, startedAt, at: Date.parse(activityAt(row)), placement: previous, ownPlacement: previous, children: [], waitingOn: null,
    }
    const { column, done } = family.placement
    const state = done || column === 'previous' ? 'earlier' : column === 'recent' ? 'idle' : column
    if (state === 'working') {
      if (issue?.projectId) workingIssues.add(issue.id)
      if (project) workingProjects.add(project.id)
    }
    for (const target of related) {
      if (!issueIds.has(target)) continue
      const references = relatedByIssue.get(target) ?? []
      references.push({ family, primaryKey: issue?.key ?? project?.key ?? null, state })
      relatedByIssue.set(target, references)
    }
    const issueId = primary && issueIds.has(primary) ? primary : null
    if (!issueId && (!project || project.id !== selectedProjectId)) continue
    const cards = issueId ? byIssue.get(issueId) ?? emptyCards() : projectCards
    if (issueId) byIssue.set(issueId, cards)
    if (state === 'earlier') {
      cards.earlier.push(row)
    } else if (state === 'idle') {
      cards.idle.push(family)
    } else {
      cards.live.push(family)
      const counts = issueId ? activity.get(issueId) ?? { waiting: 0, working: 0 } : projectActivity
      if (state === 'needs_you') counts.waiting++
      else counts.working++
      if (issueId) activity.set(issueId, counts)
    }
  }
  return result
}
