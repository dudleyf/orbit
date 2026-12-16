/** Linear's connector returns JSON in a text block, or an MCP structured result. Keep only the fields Orbit uses. */
import { isRecord, isUuid, trimmedText } from '../../shared/guards'
import { matchesNumber, type Detail, type Issue, type IssueMatch, type Project, type ProjectDetail } from '../../shared/linear'
import { isTicketId, isTicketStateType } from '../../shared/tickets'
import { httpUrl, isEvidenceUrl } from '../../shared/urls'
import { parseJsonObject } from '../jsonl'
import type { Page } from '../providers/codex/pages'
import { resultText } from '../sites/mcp/types'

/** A definitive loss of access invalidates previously loaded rows. Transient read errors leave them stale. */
export class LinearAccessError extends Error {
  readonly kind: 'denied' | 'unavailable'

  constructor(kind: LinearAccessError['kind'], message: string, readonly itemOnly = false) {
    super(message)
    this.kind = kind
  }
}

/** Never send a raw connector error (which can contain private data) through to the window. */
export function readError(message: string): Error {
  // An issue key such as ENG-403 can appear even in a timeout.
  if (/(?<!-)\b401\b|\b(unauthori[sz]ed|not authenticated|not signed in|not connected)\b/i.test(message)) {
    return new LinearAccessError('denied', 'Check your Linear connection in Codex and sign in again.')
  }
  if (/(?<!-)\b(403|404)\b|\b(forbidden|not found|permission denied|access denied|no access)\b/i.test(message)) {
    return new LinearAccessError('denied', 'Linear denied access or could not find this item. Check your Linear connection in Codex.', true)
  }
  return new Error('Could not read this page from Linear. Try again.')
}

export type Row = Record<string, unknown>

export function result(answer: unknown): Row {
  if (isRecord(answer)) {
    if (answer.isError === true) throw readError(resultText(answer.content))
    const data = answer.structuredContent ?? parseJsonObject<unknown>(resultText(answer.content))
    if (isRecord(data)) return data
  }
  throw new Error('Linear returned an unreadable page.')
}

export function page<T>(data: Row, field: string, parse: (item: unknown) => T): Page<T> {
  const items = data[field]
  if (!Array.isArray(items) || typeof data.hasNextPage !== 'boolean') throw new Error('Linear returned an incomplete page of ' + field + '.')
  const nextCursor = data.hasNextPage ? trimmedText(data.cursor) : null
  if (data.hasNextPage && !nextCursor) throw new Error('Linear did not provide the next page cursor.')
  return { data: items.map(parse), nextCursor }
}

/** Ignore an identical overlap between pages. A conflicting UUID or key makes the snapshot ambiguous. */
export function distinct<T extends { id: string; key: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  const keys = new Set<string>()
  for (const row of rows) {
    const previous = byId.get(row.id)
    if (previous && JSON.stringify(previous) === JSON.stringify(row)) continue
    if (previous || keys.has(row.key)) throw new Error('Linear returned conflicting rows. Refresh the project.')
    byId.set(row.id, row)
    keys.add(row.key)
  }
  return [...byId.values()]
}

function agreed<T>(values: (T | null | undefined)[]): T | undefined {
  const available = new Set(values.filter(value => value != null))
  return available.size === 1 ? available.values().next().value : undefined
}

/** Compare issue identities strictly, keeping optional fields only when the available copies agree. */
export function distinctMatches(rows: IssueMatch[]): IssueMatch[] {
  const byId = new Map<string, IssueMatch[]>()
  const identities = distinct(rows.map(row => {
    const copies = byId.get(row.id)
    if (copies) copies.push(row)
    else byId.set(row.id, [row])
    return { id: row.id, key: row.key, title: row.title, projectId: row.projectId }
  }))
  return identities.map(identity => {
    const copies = byId.get(identity.id)!
    const url = agreed(copies.map(row => row.url))
    const status = agreed(copies.map(row => row.status))
    const statusType = agreed(copies.map(row => row.statusType))
    return { ...identity, ...(url && { url }), ...(status && { status }), statusType: statusType ?? null }
  })
}

export function identity(data: Row): string {
  if (data.isActive === false) throw new LinearAccessError('denied', 'The connected Linear account is inactive.')
  if (!isUuid(data.id)) throw new Error('Could not verify the Linear identity.')
  return data.id.toLowerCase()
}

/** Without an exact workspace URL even a valid issue URL is unverified. */
export function workspaceSlug(data: Row): string | null {
  return typeof data.url === 'string' ? /^https:\/\/linear\.app\/([a-z0-9_-]+)\/?$/i.exec(data.url)?.[1] ?? null : null
}

export function project(row: unknown): Project {
  const name = isRecord(row) && trimmedText(row.name)
  if (!isRecord(row) || !name || !isUuid(row.uuid) || typeof row.id !== 'string' || !/^P-(?:[A-Z0-9]+-)*\d+$/.test(row.id)) {
    throw new Error('Linear returned an invalid project.')
  }
  return { id: row.uuid.toLowerCase(), key: row.id, name }
}

export function projectBrief(data: Row, projectId: string, workspaceSlug: string | null): Omit<ProjectDetail, 'issues' | 'milestones'> {
  const item = project(data)
  if (item.id !== projectId) throw new Error('Linear returned a different project.')
  const status = isRecord(data.status) && trimmedText(data.status.name)
  if (!status) throw new Error('Linear did not return the project status.')
  const url = typeof data.url === 'string' && isEvidenceUrl(data.url) ? httpUrl(data.url) : null
  const path = url && /^\/([^/]+)\/project\/[^/]+(?:\/|$)/.exec(url.pathname)
  if (url?.host !== 'linear.app' || !path || (workspaceSlug && path[1] !== workspaceSlug)) {
    throw new Error('Linear did not return a verified project URL.')
  }
  return { project: item, url: url.href, description: description(data, 'project'), status }
}

export function milestones(data: Row): ProjectDetail['milestones'] {
  if (!Array.isArray(data.milestones)) return null
  const milestones: NonNullable<ProjectDetail['milestones']> = []
  for (const row of data.milestones) {
    if (!isRecord(row)) return null
    const name = trimmedText(row.name)
    if (!name) return null
    milestones.push({ name, targetDate: trimmedText(row.targetDate), progress: trimmedText(row.progress) })
  }
  return milestones
}

/** Keep names and emails of other project members out of the renderer. */
export function catalogProject(row: unknown, userId: string): Project {
  const item = project(row)
  const me = (user: unknown) => isRecord(user) && isUuid(user.id) && user.id.toLowerCase() === userId
  if (!isRecord(row) || !Array.isArray(row.members) || row.lead === undefined) return item
  return { ...item, mine: me(row.lead) || row.members.some(me) }
}

export function issueProject(row: unknown): string | null {
  if (isRecord(row) && row.projectId === null) return null
  if (!isRecord(row) || !isUuid(row.projectId)) throw new Error('Could not verify the issue’s project.')
  return row.projectId.toLowerCase()
}

function issueUrl(raw: unknown, key: string): string | undefined {
  const url = typeof raw === 'string' && isEvidenceUrl(raw) ? httpUrl(raw) : null
  if (url?.host === 'linear.app' && new RegExp('^/[^/]+/issue/' + key + '(?:/|$)').test(url.pathname)) return url.href
}

/** A workspace search also finds numbers mentioned in titles and descriptions. Never navigate by those. */
export function issueMatch(row: unknown, number: string): IssueMatch | null {
  if (!isRecord(row) || !isTicketId(row.id)) throw new Error('Could not verify the Linear issue key.')
  if (!matchesNumber(row.id, number) || row.archivedAt) return null
  const title = trimmedText(row.title)
  if (!title || !isUuid(row.uuid) || row.archivedAt !== null || (row.projectId !== null && !isUuid(row.projectId))) {
    throw new Error('Could not verify the Linear issue match.')
  }
  const url = issueUrl(row.url, row.id)
  const status = trimmedText(row.status)
  return {
    id: row.uuid.toLowerCase(), key: row.id, title, projectId: row.projectId?.toLowerCase() ?? null,
    ...(url && { url }), ...(status && { status }),
    statusType: isTicketStateType(row.statusType) ? row.statusType : null,
  }
}

export function exactMatch(row: Row, id: string): IssueMatch | null {
  if (!isTicketId(row.id) || !isUuid(row.uuid)) throw new Error('Could not verify the Linear issue identity.')
  if (isUuid(id) ? row.uuid.toLowerCase() !== id.toLowerCase() : row.id !== id) return null
  return issueMatch(row, row.id)
}

export function issue(row: unknown): Issue {
  if (!isRecord(row) || !isTicketId(row.id) || !isUuid(row.uuid)) throw new Error('Could not verify the Linear issue identity.')
  if (row.archivedAt !== null) throw new Error(row.archivedAt ? 'This Linear issue is archived.' : 'Could not verify whether this issue is archived.')
  if (!isUuid(row.projectId)) throw new Error('This issue has no verified Linear project.')
  const parent = isUuid(row.parentId) ? row.parentId.toLowerCase() : row.parentId
  if (parent !== null && !isUuid(parent) && !isTicketId(parent)) throw new Error('Linear returned an invalid parent issue.')
  const title = trimmedText(row.title)
  const status = trimmedText(row.status)
  if (!title || !status) throw new Error('Linear did not return the issue title and status.')
  const url = issueUrl(row.url, row.id)
  if (!url) throw new Error('The Linear URL does not match the issue.')
  return {
    id: row.uuid.toLowerCase(), key: row.id, title, projectId: row.projectId.toLowerCase(), parent,
    url, status, statusType: isTicketStateType(row.statusType) ? row.statusType : null,
  }
}

/** An explicit null verifies an empty description. Require the field on every read. */
export function description(data: Row, kind: 'issue' | 'project' = 'issue'): string {
  if (data.description === null) return ''
  if (typeof data.description !== 'string') throw new Error(`Linear did not return the ${kind} description.`)
  return data.description
}

export function blockers(data: Row): string[] {
  if (!isRecord(data.relations) || !Array.isArray(data.relations.blockedBy)) throw new Error('Missing Linear relations.')
  return data.relations.blockedBy.map((entry: unknown) => {
    if (!isRecord(entry) || !isTicketId(entry.id) || !trimmedText(entry.title)) throw new Error('Invalid blocker.')
    return entry.id + ' ' + entry.title
  })
}

export function pullRequests(data: Row): string[] {
  if (!Array.isArray(data.attachments)) throw new Error('Missing Linear attachments.')
  const links = new Set<string>()
  for (const attachment of data.attachments) {
    const url = isRecord(attachment) ? httpUrl(attachment.url) : null
    if (url?.origin !== 'https://github.com' || url.username || url.password) continue
    const pr = /^\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*(?=\/|$)/.exec(url.pathname)
    if (pr) links.add(url.origin + pr[0])
  }
  return [...links]
}

export type Comment = Detail['comments'][number] & { id: string }

export function comment(row: unknown): Comment {
  if (!isRecord(row) || typeof row.body !== 'string' || typeof row.createdAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt))) {
    throw new Error('Invalid Linear comment.')
  }
  const author = trimmedText(isRecord(row.author) ? row.author.name : row.author)
  const id = trimmedText(row.id)
  if (!id || !author) throw new Error('Invalid Linear comment identity.')
  return { id, author, createdAt: row.createdAt, body: row.body }
}
