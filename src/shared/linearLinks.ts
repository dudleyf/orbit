import { isSessionCardKey, oneRowPerCard } from './board'
import { isRecord, isUuid } from './guards'
import { isProjectKey, PROJECT_KEY, type Link, type Project } from './linear'
import { familyMembers, sessionFamilies } from './outside'
import { isTicketId, TICKET_ID } from './tickets'
import type { OutsideRow } from './types'

export type CandidateSource = 'title' | 'message' | 'worktree' | 'branch' | 'created'
export type Candidate = { key: string; source: CandidateSource; scoped: boolean }
/** Issue suggestions and project destinations stay separate. Never send a project key to issue lookup. */
export type Candidates = { automatic: Candidate | null; suggestions: Candidate[]; project?: Project }

export type LinkSource = 'launch' | 'manual' | Exclude<CandidateSource, 'created'>
export type LinkEntry = {
  /** A null issue primary leaves the card unlinked unless a direct project is set. */
  primary: string | null
  directProjectId?: string
  related: string[]
  source: LinkSource
  startedAt: number
  /** Zero until the first edit, including for a projected launch. */
  revision: number
  /** The winning receipt can change without an edit when runs share a native session. */
  launchRunId?: string
}
export type LinkBook = {
  entries: Record<string, LinkEntry>
  /** Cards already claimed in any account, including explicit unlinks. Never infer a link for these. */
  blocked: string[]
}
export type LinkVersion = {
  expectedRevision: number
  expectedLaunchRunId?: string
}
export type LinkEdit = Pick<LinkEntry, 'primary' | 'directProjectId' | 'related'> & LinkVersion & {
  cardKey: string
  source: Exclude<LinkSource, 'launch'>
  /** A precondition for inferred edits across IPC. Never stored with the association. */
  candidate?: Pick<Candidate, 'key' | 'scoped'>
}

/** Validate the same edit payload at the IPC boundary and in the fixture bridge. */
export function validLinkEdits(edits: unknown): edits is LinkEdit[] {
  return Array.isArray(edits) && edits.length > 0 && edits.length <= 250 && [...edits].every(validLinkEdit) &&
    new Set(edits.map(edit => edit.cardKey)).size === edits.length
}

function validLinkEdit(edit: unknown): edit is LinkEdit {
  if (!isRecord(edit)) return false
  const { cardKey, primary, directProjectId, related, source, expectedRevision, expectedLaunchRunId, candidate } = edit
  const manual = source === 'manual'
  const hasProject = Object.hasOwn(edit, 'directProjectId')
  const hasLaunch = Object.hasOwn(edit, 'expectedLaunchRunId')
  if (hasProject && (primary !== null || !isUuid(directProjectId))) return false
  if (hasLaunch && (!manual || !isUuid(expectedLaunchRunId))) return false
  if (Object.keys(edit).length !== 5 + Number(!manual || hasLaunch) + Number(hasProject)) return false
  if (!manual) {
    if (expectedRevision !== 0 || !isRecord(candidate) || Object.keys(candidate).length !== 2) return false
    const valid = hasProject ? isProjectTitle(source, candidate) : isCandidateKey(candidate.key) && typeof candidate.scoped === 'boolean'
    if (!valid) return false
  }
  if (typeof cardKey !== 'string' || !isSessionCardKey(cardKey) ||
    typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
    typeof source !== 'string' || !['manual', 'branch', 'worktree', 'message', 'title'].includes(source) ||
    !Array.isArray(related) || ![...related].every(isUuid)) return false
  const destination = hasProject ? directProjectId : primary
  if (destination === null) return manual && !related.length
  if (!isUuid(destination) || (!manual && related.length)) return false
  return new Set([destination, ...related].map(id => id.toLowerCase())).size === related.length + 1
}

export function launchEntry(link: Link, revision = 0): LinkEntry {
  const { issueId, directProjectId, startedAt, runId } = link
  return {
    primary: issueId ?? null,
    ...(directProjectId === undefined ? {} : { directProjectId }),
    related: [], source: 'launch', startedAt, revision, launchRunId: runId,
  }
}

export function versionMatches(entry: LinkEntry | undefined, expected: LinkVersion): boolean {
  return (entry?.revision ?? 0) === expected.expectedRevision && entry?.launchRunId === expected.expectedLaunchRunId
}

export function isLinkRoot(row: OutsideRow): boolean {
  return !row.parentId && !row.hasParent && !row.dotTask
}

export function candidateMatches(edit: LinkEdit, candidates: Map<string, Candidates>): boolean {
  if (edit.source === 'manual') return true
  const { project, automatic: current } = candidates.get(edit.cardKey) ?? {}
  if (edit.directProjectId) return project?.id === edit.directProjectId.toLowerCase() && project.key === edit.candidate?.key
  return current?.source === edit.source && current.key === edit.candidate?.key && current.scoped === edit.candidate.scoped
}

// Consume the Markdown label and entire URL before looking for bare keys. Parentheses can be part of a path.
// Consume whole project keys too, so P-OPS-ENG-10 cannot contribute ENG-10.
const URL_START = /(\[[^\]]*\]\(\s*<?)?(\b[a-z]+:\/\/|\/\/|\blinear\.app\/)/
const KEY_TOKEN = '(?<![A-Z0-9])(?:' + PROJECT_KEY + '|' + TICKET_ID + ')(?![A-Z0-9])'
const REFERENCES = new RegExp(URL_START.source + '|' + KEY_TOKEN, 'gi')
const DIRECT = /^(?:(?:can|could|would) you )?(?:please )?(?:implement|fix|review|work on)(?: (?:issue|ticket))?\s+$/i

/** A Markdown destination ends at its unmatched closing parenthesis. Keep balanced pairs in the URL. */
function urlEnd(text: string, start: number, markdown: boolean): number {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (/[\s<>"]/.test(ch)) return i
    if (!markdown) continue
    if (ch === '\\' && /[()\\]/.test(text[i + 1])) {
      i++
      continue
    }
    if (ch === '(') depth++
    if (ch === ')' && depth-- === 0) return i
  }
  return text.length
}

export function scopedIssueKey(url: string, workspaceSlug: string | null): string | null {
  const match = /^https:\/\/linear\.app\/([^/?#]+)\/issue\/([^/?#]+)/i.exec(url.replace(/[.,;:!')\]]+$/, ''))
  if (!match || !workspaceSlug || match[1] !== workspaceSlug) return null
  return match[2].toUpperCase()
}

export function isCandidateKey(key: unknown): key is string {
  return isTicketId(key) && key.length <= 64 && !key.startsWith('P-')
}

export function isProjectTitle(source: unknown, candidate: unknown): boolean {
  return source === 'title' && isRecord(candidate) && candidate.scoped === false && isProjectKey(candidate.key)
}

function candidates(row: OutsideRow, workspaceSlug: string | null, dedicated: boolean, pins: Map<string, Project>): Candidates {
  const title: Candidate[] = []
  const projectKeys: string[] = []
  const message: Candidate[] = []
  const checkout: Candidate[] = []
  const created: Candidate[] = []
  let direct = false

  function scan(text: string, source: CandidateSource, group: Candidate[]) {
    const tokens = new RegExp(REFERENCES)
    let match
    while ((match = tokens.exec(text))) {
      const [, label, url] = match
      let key: string | null
      if (url) {
        const start = tokens.lastIndex - url.length
        tokens.lastIndex = urlEnd(text, tokens.lastIndex, !!label && !label.endsWith('<'))
        key = scopedIssueKey(text.slice(start, tokens.lastIndex), workspaceSlug)
      } else {
        key = match[0].toUpperCase()
        if (source === 'title' && key.startsWith('P-')) projectKeys.push(key)
      }
      if (!isCandidateKey(key)) continue
      if (source === 'message' && (match.index === 0 || DIRECT.test(text.slice(0, match.index)))) direct = true
      group.push({ key, source, scoped: !!url })
    }
  }

  const first = row.firstMessage.trim()
  const name = row.title?.trim()
  if (name && !row.instructionTitle && name.toLowerCase() !== first.toLowerCase()) scan(name, 'title', title)
  scan(first, 'message', message)
  if (row.worktree) scan(row.worktree.name, 'worktree', checkout)
  if (row.git?.branch) scan(row.git.branch, 'branch', checkout)
  for (const ticket of row.tickets ?? []) {
    const key = ticket.id.toUpperCase()
    if (isCandidateKey(key) && (!ticket.url || scopedIssueKey(ticket.url, workspaceSlug) === key)) {
      created.push({ key, source: 'created', scoped: !!ticket.url })
    }
  }

  // A specific issue in the title still wins. A project title rules out weaker evidence even before pinning.
  const project = !title.length && projectKeys.length && projectKeys.every(key => key === projectKeys[0])
    ? pins.get(projectKeys[0]) : undefined
  const strongest = title.length || projectKeys.length ? title : direct ? message : dedicated ? checkout : []
  const automatic = strongest.length && strongest.every(c => c.key === strongest[0].key) ? strongest[0] : null
  // Keep the winning source, allowing a later URL to prove membership for that same key.
  const suggestions = new Map<string, Candidate>()
  for (const candidate of [...title, ...message, ...checkout, ...created]) {
    const prior = automatic?.key === candidate.key ? automatic : suggestions.get(candidate.key)
    if (prior) prior.scoped ||= candidate.scoped
    else suggestions.set(candidate.key, candidate)
  }
  return { automatic, suggestions: [...suggestions.values()], ...(project && { project }) }
}

/** Infer only from retained roots. A checkout used by two families is weak evidence even for its first user. */
export function linkCandidates(rows: OutsideRow[], workspaceSlug: string | null, pinnedProjects: Project[] = []): Map<string, Candidates> {
  const pins = new Map(pinnedProjects.map(project => [project.key, project]))
  // Keep even the oldest families together, independent of Home's age limit.
  const families = sessionFamilies(oneRowPerCard(rows), Date.now(), () => true)
  const counts = new Map<string, number>()
  for (const family of families) {
    const paths = new Set(familyMembers(family).map(({ row }) => row.worktree?.path ?? row.folder))
    for (const path of paths) if (path) counts.set(path, (counts.get(path) ?? 0) + 1)
  }
  const result = new Map<string, Candidates>()
  // Discovery batches in insertion order. Get live families, including waiting children, into the first batch.
  const live = ({ placement }: typeof families[number]) => Number(placement.column === 'needs_you' || placement.column === 'working')
  families.sort((a, b) => live(b) - live(a))
  for (const { row } of families) {
    if (!isLinkRoot(row)) continue
    const dedicated = !!row.worktree && counts.get(row.worktree.path) === 1
    result.set(row.cardKey, candidates(row, workspaceSlug, dedicated, pins))
  }
  return result
}
