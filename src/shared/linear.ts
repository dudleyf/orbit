import { AttachmentContentError, parseMessage } from './attachments'
import { isRecord, isUuid } from './guards'
import type { LinkBook } from './linearLinks'
import { projectTree } from './linearTree'
import { modelRoute } from './models'
import { CONTEXT_OPENER } from './orbitContext'
import type { NewSession } from './thread'
import { isTicketId, type TicketStateType } from './tickets'
import { safeBlock, safeLine } from './untrusted'

/** IDs persist through renames and moves. Keys are the human-readable identifiers Linear displays. */
export type Scope = { workspaceId: string; userId: string }
export type Project = { id: string; key: string; name: string; mine?: boolean }
/** Project identifiers can include several segments or just a number after P-. */
export const PROJECT_KEY = 'P-(?:[A-Z0-9]+-)*\\d+'
const projectKeyPattern = new RegExp('^' + PROJECT_KEY + '$')
export const isProjectKey = (value: unknown): value is string => typeof value === 'string' && projectKeyPattern.test(value)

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
export type Read<T, Failure = never> =
  | { kind: 'ok'; value: T }
  | { kind: 'unavailable' | 'denied'; message: string }
  | { kind: 'transient'; message: string; candidateConflicts?: string[]; projectUrl?: string }
  | Failure
export type LinkSave = Read<LinkBook, { kind: 'projectUnavailable'; projectIds: string[]; message: string }>
export type VerifiedScope = { scope: Scope; workspaceSlug: string | null }
export type LinkSnapshot = VerifiedScope & { book: LinkBook }
/** Main can attach the local link book to the same verified catalog read. */
export type Catalog = { scope: Scope; projects: Project[]; workspaceSlug?: string | null; book?: LinkBook }
export type IssueMatch = Pick<Issue, 'id' | 'key' | 'title'> & { projectId: string | null } &
  Partial<Pick<Issue, 'url' | 'status' | 'statusType'>>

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

export type ProjectDetail = {
  project: Project
  url: string
  description: string
  status: string
  /** Null is a failed milestone read. An empty array is a verified empty list. */
  milestones: { name: string; targetDate: string | null; progress: string | null }[] | null
  issues: Issue[]
}

/** The renderer returns only the identity and section hashes it reviewed. Main builds the body again at send. */
export type Review = { target: Target; hashes: Record<string, string> }
export type ProjectReview = { target: Selection & { kind: 'project' }; hashes: Record<string, string> }
export type ProjectPreview = { review: ProjectReview; body: string; missing: string[] }
export type Preview = { review: Review; body: string; missing: string[]; detail: Detail }
export type Decision =
  | { kind: 'ready' }
  | { kind: 'changed'; preview: Preview; sections: string[] }
  | { kind: 'partial'; preview: Preview }
  | { kind: 'moved'; target: Target }

export type Launch = { requestId: string; review: Review; acceptMissing: boolean; input: NewSession }
export type ProjectLaunch = Omit<Launch, 'review'> & { review: ProjectReview }
type LaunchResult = { kind: 'created'; runId: string } | { kind: 'invalid'; message: string }
type ProjectDecision =
  | { kind: 'ready' }
  | { kind: 'changed'; preview: ProjectPreview; sections: string[] }
  | { kind: 'partial'; preview: ProjectPreview }
export type Outcome = Exclude<Decision, { kind: 'ready' }> | LaunchResult
export type ProjectOutcome = Exclude<ProjectDecision, { kind: 'ready' }> | LaunchResult

const sessionFields = ['provider', 'model', 'effort', 'fast', 'permissionProfile', 'folder', 'extraFolders', 'text', 'images']
const projectSectionNames = ['project', 'status', 'description', 'milestones', 'issues', 'omissions'] as const

/** Main parses the allowed fresh-session fields before accepting a message. */
export function isLaunchInput(input: unknown): input is Record<string, unknown> {
  return isRecord(input) && Object.keys(input).every(key => sessionFields.includes(key))
}

export function isProjectLaunch(value: unknown): value is ProjectLaunch {
  if (!isRecord(value) || Object.keys(value).length !== 4 || !isUuid(value.requestId) || typeof value.acceptMissing !== 'boolean') return false
  const { review, input } = value
  if (!isLaunchInput(input) || input.provider !== 'codex' || typeof input.model !== 'string' || modelRoute(input.model, 'codex')) return false
  if (!isRecord(review) || Object.keys(review).length !== 2) return false
  const { target, hashes } = review
  return isRecord(target) && Object.keys(target).length === 4 && target.kind === 'project' &&
    isUuid(target.workspaceId) && isUuid(target.userId) && isUuid(target.projectId) &&
    isRecord(hashes) && Object.keys(hashes).length === projectSectionNames.length &&
    projectSectionNames.every(name => typeof hashes[name] === 'string' && /^[a-f0-9]{64}$/.test(hashes[name]))
}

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
export type Link = Scope & { startedAt: number; runId?: string } & (
  | { issueId: string; directProjectId?: never }
  | { directProjectId: string; issueId?: never }
)

type LaunchTarget = Target | ProjectReview['target']

export function isProjectTarget(target: LaunchTarget): target is ProjectReview['target'] {
  return 'kind' in target && target.kind === 'project'
}

/** The original receipt is scoped to one kind and item even if the session card is moved later. */
export function sameLaunchTarget(link: Link, target: LaunchTarget): boolean {
  if (link.workspaceId !== target.workspaceId || link.userId !== target.userId) return false
  if (isProjectTarget(target)) return isUuid(target.projectId) && link.directProjectId === target.projectId
  return isUuid(target.issueId) && link.issueId === target.issueId
}

function changedSections(previous: Record<string, string>, fresh: Record<string, string>): string[] {
  const names = new Set([...Object.keys(fresh), ...Object.keys(previous)])
  return [...names].filter(name => fresh[name] !== previous[name])
}

// The limit includes the full UTF-8 reference, leaving room for the user's prompt.
export const MAX_LINEAR_CONTEXT_BYTES = 128 * 1024
export const LINEAR_CONTEXT_TOO_LARGE = 'This Linear context is too large to send (128 KiB maximum). Start from Home with a shorter excerpt.'
export const linearContextBody = (sections: Record<string, string>): string =>
  [...CONTEXT_OPENER, Object.values(sections).filter(Boolean).join('\n\n'), '</orbit_context>'].join('\n')

export function compare(review: Review, fresh: Preview, acceptMissing: boolean): Decision {
  const { target, hashes } = fresh.review
  const previous = review.target
  if (previous.workspaceId !== target.workspaceId || previous.userId !== target.userId || previous.issueId !== target.issueId) {
    throw new Error('The Linear workspace, account or issue changed. Select the issue again.')
  }
  if (previous.projectId !== target.projectId) return { kind: 'moved', target }
  const sections = changedSections(review.hashes, hashes)
  if (sections.length) return { kind: 'changed', preview: fresh, sections }
  if (fresh.missing.length && acceptMissing !== true) return { kind: 'partial', preview: fresh }
  return { kind: 'ready' }
}

export function compareProject(review: ProjectReview, fresh: ProjectPreview, acceptMissing: boolean): ProjectDecision {
  const { target, hashes } = fresh.review
  const previous = review.target
  if (previous.workspaceId !== target.workspaceId || previous.userId !== target.userId || previous.projectId !== target.projectId) {
    throw new Error('The Linear workspace, account or project changed. Select the project again.')
  }
  const sections = changedSections(review.hashes, hashes)
  if (sections.length) return { kind: 'changed', preview: fresh, sections }
  if (fresh.missing.length && acceptMissing !== true) return { kind: 'partial', preview: fresh }
  return { kind: 'ready' }
}

/** The complete, unfiltered reference shared by the connector and the fixture. */
export function projectSections(at: Selection, detail: ProjectDetail) {
  const { project, milestones, issues } = detail
  if (project.id !== at.projectId || issues.some(issue => issue.projectId !== project.id)) {
    throw new Error('Could not verify the Linear project and issues.')
  }
  const target = { kind: 'project' as const, workspaceId: at.workspaceId, userId: at.userId, projectId: project.id }
  const missing = milestones === null ? ['milestones'] : []
  const line = (text: string) => safeLine(text, Infinity)
  const { rows } = projectTree(issues, new Map(), { all: true, query: '', folds: {}, revealed: new Set() })
  const issueRows = rows.map(({ issue, depth }) =>
    '  '.repeat(depth) + '- ' + line(issue.key) + ' ' + line(issue.title) + ' · ' + line(issue.status))
  const milestoneRows = (milestones ?? []).map(({ name, targetDate, progress }) => {
    const fields = [name, targetDate, progress].filter((field): field is string => field !== null).map(line)
    return '- ' + fields.join(' · ')
  })
  const sections: Record<typeof projectSectionNames[number], string> = {
    project: 'Linear project: ' + line(project.key) + ' ' + line(project.name) + '\n' + line(detail.url),
    status: 'Linear status: ' + line(detail.status),
    description: 'Description:\n' + safeBlock(detail.description, Infinity),
    milestones: milestones === null ? '' : ['Milestones:', ...(milestoneRows.length ? milestoneRows : ['None.'])].join('\n'),
    issues: ['Issues:', ...(issueRows.length ? issueRows : ['No issues.'])].join('\n'),
    omissions: missing.length ? 'Unavailable from Linear: ' + missing.join(', ') : '',
  }
  return { target, missing, sections }
}
