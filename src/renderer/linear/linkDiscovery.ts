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
export type FreshPage = { issues: readonly Issue[] }
export type CheckedPages = WeakMap<FreshPage, Set<string>>

/** Only a pinned project's issues provide local key evidence. Workspace-qualified keys can also be resolved. */
export function discovery(book: LinkBook, candidates: Map<string, Candidates>,
  pages: { displayed: Issue[]; fresh?: FreshPage[]; pinned: Issue[]; checked?: CheckedPages }, resolved: Resolved,
  automatic: boolean, editing: string | undefined, conflicts: LinkEdit[], homeLabels?: Map<string, string>,
  verified: Resolved = resolved) {
  const blocked = new Set(book.blocked)
  for (const edit of conflicts) blocked.add(edit.cardKey)
  const ids = new Set<string>()
  const edits: LinkEdit[] = []
  const issues = new Map<string, IssueMatch>()
  const duplicates = new Set<string>()
  for (const issue of pages.displayed) {
    const existing = issues.get(issue.id)
    if (existing && existing.projectId !== issue.projectId) duplicates.add(issue.id)
    issues.set(issue.id, issue)
  }
  for (const id of duplicates) issues.delete(id)
  for (const [id, match] of verified) {
    if (!match) {
      issues.delete(id)
      continue
    }
    if (id !== match.id && verified.has(match.id)) continue
    const displayed = issues.get(match.id)
    // A resolved UUID can name a new owner or key before its tree becomes available.
    if (displayed?.projectId !== match.projectId || displayed?.key !== match.key) issues.set(match.id, match)
  }
  const need = (id: string, verify = false) => {
    if (!resolved.has(id) && (verify || !issues.has(id))) ids.add(id)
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
    for (const id of duplicates) need(id, true)
    for (const page of pages.fresh ?? []) {
      const checked = pages.checked?.get(page)
      for (const { id, projectId } of page.issues) {
        if (verified.has(id) && verified.get(id)?.projectId !== projectId && !checked?.has(id)) ids.add(id)
      }
    }
    const local = new Map<string, Issue>()
    for (const issue of pages.pinned) {
      const current = issues.get(issue.id)
      if (current?.key === issue.key && current.projectId === issue.projectId) local.set(issue.key, issue)
    }
    for (const [cardKey, { automatic: candidate, project }] of candidates) {
      const entry = book.entries[cardKey]
      // A primary can move or become projectless. A stack page may still list the old owner.
      if (entry?.primary) need(entry.primary, true)
      if (blocked.has(cardKey) || entry || editing === cardKey) continue
      if (project) {
        edits.push({ cardKey, primary: null, directProjectId: project.id, related: [], expectedRevision: 0,
          source: 'title', candidate: { key: project.key, scoped: false } })
        continue
      }
      if (!candidate || candidate.source === 'created') continue
      const { key, source, scoped } = candidate
      const issue = local.get(key) ?? (scoped && resolved.get(key))
      if (issue && issues.get(issue.id)?.key === key) {
        edits.push({ cardKey, primary: issue.id, related: [], expectedRevision: 0, source, candidate: { key, scoped } })
      } else if (scoped && !resolved.has(key)) ids.add(key)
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
export function resolver(bridge: OrbitBridge, scope: Scope, revision: () => number) {
  type Pending = { batch: Promise<Read<IssueMatch[]>>; started: number }
  const pending = new Map<string, Pending>()
  return async (ids: string[]): Promise<Read<{ data: Resolved; started: Map<string, number> }>> => {
    const missing = ids.filter(id => !pending.has(id))
    if (missing.length) {
      const request = { started: revision(), batch: read(bridge.linear.resolve(scope, missing)) }
      for (const id of missing) pending.set(id, request)
      void request.batch.then(() => {
        for (const id of missing) pending.delete(id)
      })
    }
    const work = ids.map(id => ({ id, request: pending.get(id)! }))
    const data: Resolved = new Map()
    const started = new Map<string, number>()
    for (const { id, request } of work) {
      const result = await request.batch
      if (result.kind !== 'ok') return result
      data.set(id, result.value.find(issue => issue.id === id || issue.key === id) ?? null)
      started.set(id, request.started)
    }
    return { kind: 'ok', value: { data, started } }
  }
}
