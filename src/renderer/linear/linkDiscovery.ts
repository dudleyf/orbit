import type { Issue, IssueMatch, Read, Scope } from '../../shared/linear'
import { launchEntry, type Candidates, type LinkBook, type LinkEdit } from '../../shared/linearLinks'
import type { OrbitBridge, OutsideRow } from '../../shared/types'

/** A newly launched row can reach the window before the next book. Never replace a manual decision. */
export function withLaunchLinks(book: LinkBook, scope: Scope, rows: OutsideRow[]): LinkBook {
  const entries = { ...book.entries }
  const blocked = new Set(book.blocked)
  for (const { linear, cardKey } of rows) {
    if (!linear) continue
    blocked.add(cardKey)
    if (linear.workspaceId !== scope.workspaceId || linear.userId !== scope.userId) continue
    const old = entries[cardKey]
    if (old?.source === 'manual' || (old?.source === 'launch' && old.startedAt <= linear.startedAt)) continue
    entries[cardKey] = launchEntry(linear, old?.revision)
  }
  return { entries, blocked: [...blocked] }
}

export type Resolved = Map<string, IssueMatch | null>

/** Key lookups are evidence for scoped candidates only. A bare key must be in the selected project itself. */
export function discovery(book: LinkBook, candidates: Map<string, Candidates>, project: Issue[], resolved: Resolved,
  automatic: boolean, editing: string | undefined, conflicts: LinkEdit[], homeLabels?: Map<string, string>) {
  const blocked = new Set(book.blocked)
  for (const edit of conflicts) blocked.add(edit.cardKey)
  const ids = new Set<string>()
  const edits: LinkEdit[] = []
  const local = new Map(project.map(issue => [issue.key, issue]))
  const issues = new Map<string, IssueMatch>()
  for (const match of resolved.values()) if (match) issues.set(match.id, match)
  for (const issue of project) issues.set(issue.id, issue)
  const need = (id: string) => {
    if (!issues.has(id) && !resolved.has(id)) ids.add(id)
  }
  const current = editing && book.entries[editing]
  if (current) {
    if (current.primary) need(current.primary)
    for (const id of current.related) need(id)
  }
  if (editing && homeLabels?.size) {
    for (const { primary } of Object.values(book.entries)) {
      if (primary && homeLabels.has(primary)) need(primary)
    }
  }
  if (automatic) {
    for (const [cardKey, { automatic: candidate }] of candidates) {
      const entry = book.entries[cardKey]
      // A confirmed primary can move or become projectless even without a related reference to display.
      if (entry?.primary) need(entry.primary)
      if (blocked.has(cardKey) || entry || editing === cardKey || !candidate || candidate.source === 'created') continue
      const { key, source, scoped } = candidate
      const issue = local.get(key) ?? (scoped && resolved.get(key))
      if (issue) edits.push({ cardKey, primary: issue.id, related: [], expectedRevision: 0, source, candidate: { key, scoped } })
      else if (scoped && !resolved.has(key)) ids.add(key)
    }
  }
  return { issues, ids: [...ids].slice(0, 250), edits: edits.slice(0, 250) }
}

/** A rejected IPC call is not evidence of lost access. */
export async function read<T, Failure = never>(request: Promise<Read<T, Failure>>): Promise<Read<T, Failure>> {
  try {
    return await request
  } catch {
    return { kind: 'transient', message: 'Could not read Linear. Try again.' }
  }
}

/** Repeated board broadcasts can change the candidate set before one connector read finishes. */
export function resolver(bridge: OrbitBridge, scope: Scope) {
  const pending = new Map<string, Promise<Read<IssueMatch[]>>>()
  return async (ids: string[]): Promise<Read<Resolved>> => {
    const missing = ids.filter(id => !pending.has(id))
    if (missing.length) {
      const batch = read(bridge.linear.resolve(scope, missing))
      for (const id of missing) pending.set(id, batch)
    }
    const resolved: Resolved = new Map()
    for (const id of ids) {
      const result = await pending.get(id)!
      if (result.kind !== 'ok') return result
      resolved.set(id, result.value.find(issue => issue.id === id || issue.key === id) ?? null)
    }
    return { kind: 'ok', value: resolved }
  }
}
