import { AttachmentContentError, parseMessage } from './attachments'
import type { LinkBook } from './linearLinks'
import type { NewSession } from './thread'
import { isTicketId, type TicketStateType } from './tickets'

/** IDs persist through renames and moves. Keys are the human-readable identifiers Linear displays. */
export type Scope = { workspaceId: string; userId: string }
export type Project = { id: string; key: string; name: string; mine?: boolean }
export type Selection = Scope & { projectId: string }
export type Target = Selection & { issueId: string }
export type Issue = {
  id: string
  key: string
  title: string
  projectId: string
  /** Linear may name an issue's parent by key or UUID. */
  parent: string | null
  url: string
  status: string
  statusType: TicketStateType | null
}
export type Read<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'unavailable' | 'denied'; message: string }
  | { kind: 'transient'; message: string; candidateConflicts?: string[] }
export type VerifiedScope = { scope: Scope; workspaceSlug: string | null }
export type LinkSnapshot = VerifiedScope & { book: LinkBook }
/** Main can attach the local link book to the same verified catalog read. */
export type Catalog = { scope: Scope; projects: Project[]; workspaceSlug?: string | null; book?: LinkBook }
export type IssueMatch = Pick<Issue, 'id' | 'key' | 'title'> & { projectId: string | null }

/** Only send an issue identifier or a bare number to Linear. Project text stays local. */
export function isIssueNumber(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && (isTicketId(value) || /^\d+$/.test(value))
}

/** The project picker and session editor share one boundary for text sent to issue lookup. */
export function issueNumber(text: string, workspaceSlug?: string | null) {
  const url = /^https:\/\/linear\.app\/([^/?#]+)\/issue\/([^/?#]+)/i.exec(text)
  if (url && url[1] !== workspaceSlug) return null
  const value = (url?.[2] ?? text.replace(/^#/, '')).toUpperCase()
  // P-123 and P-TEAM-123 are Linear project keys.
  return !value.startsWith('P-') && isIssueNumber(value) ? value : null
}

export function matchesNumber(key: string, number: string): boolean {
  return key === number || key.endsWith('-' + number)
}

export type Detail = {
  issue: Issue
  description: string
  project: Project
  parents: Issue[]
  parentSummary: string
  blockers: string[]
  links: string[]
  missing: string[]
  moreComments: boolean
  comments: { author: string; createdAt: string; body: string }[]
}

/** The renderer returns only the identity and section hashes it reviewed. Main builds the body again at send. */
export type Review = { target: Target; hashes: Record<string, string> }
export type Preview = { review: Review; body: string; missing: string[]; detail: Detail }
export type Decision =
  | { kind: 'ready' }
  | { kind: 'changed'; preview: Preview; sections: string[] }
  | { kind: 'partial'; preview: Preview }
  | { kind: 'moved'; target: Target }

export type Launch = { requestId: string; review: Review; acceptMissing: boolean; input: NewSession }
export type Outcome = Exclude<Decision, { kind: 'ready' }> | { kind: 'created'; runId: string } | { kind: 'invalid'; message: string }

/** Reject malformed IPC, but let the user replace a bad upload before a launch can create a session. */
export function launchMessage(text: unknown, images: unknown) {
  try {
    return parseMessage(text, images)
  } catch (error) {
    if (!(error instanceof AttachmentContentError)) throw error
    return { kind: 'ok', value: { kind: 'invalid', message: error.message } } as const
  }
}

/** Only the stable identity and original launch time travel with a board row. */
export type Link = Scope & { issueId: string; startedAt: number; runId?: string }

export function compare(review: Review, fresh: Preview, acceptMissing: boolean): Decision {
  const { target, hashes } = fresh.review
  const previous = review.target
  if (previous.workspaceId !== target.workspaceId || previous.userId !== target.userId || previous.issueId !== target.issueId) {
    throw new Error('The Linear workspace, account or issue changed. Select the issue again.')
  }
  if (previous.projectId !== target.projectId) return { kind: 'moved', target }
  const names = new Set([...Object.keys(hashes), ...Object.keys(review.hashes)])
  const sections = [...names].filter(name => hashes[name] !== review.hashes[name])
  if (sections.length) return { kind: 'changed', preview: fresh, sections }
  if (fresh.missing.length && acceptMissing !== true) return { kind: 'partial', preview: fresh }
  return { kind: 'ready' }
}
