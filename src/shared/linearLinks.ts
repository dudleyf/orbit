import { oneRowPerCard } from './board'
import type { Link } from './linear'
import { familyMembers, sessionFamilies } from './outside'
import { isTicketId, TICKET_ID } from './tickets'
import type { OutsideRow } from './types'

export type CandidateSource = 'title' | 'message' | 'worktree' | 'branch' | 'created'
export type Candidate = { key: string; source: CandidateSource; scoped: boolean }
export type Candidates = { automatic: Candidate | null; suggestions: Candidate[] }

export type LinkSource = 'launch' | 'manual' | Exclude<CandidateSource, 'created'>
export type LinkEntry = {
  /** Null is an explicit unlink, including when the session originally launched from an issue. */
  primary: string | null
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
export type LinkEdit = Pick<LinkEntry, 'primary' | 'related'> & LinkVersion & {
  cardKey: string
  source: Exclude<LinkSource, 'launch'>
  /** A precondition for inferred edits across IPC. Never stored with the association. */
  candidate?: Pick<Candidate, 'key' | 'scoped'>
}

export function launchEntry(link: Link, revision = 0): LinkEntry {
  return { primary: link.issueId, related: [], source: 'launch', startedAt: link.startedAt, revision, launchRunId: link.runId }
}

export function versionMatches(entry: LinkEntry | undefined, expected: LinkVersion): boolean {
  return (entry?.revision ?? 0) === expected.expectedRevision && entry?.launchRunId === expected.expectedLaunchRunId
}

export function isLinkRoot(row: OutsideRow): boolean {
  return !row.parentId && !row.hasParent && !row.dotTask
}

export function candidateMatches(edit: LinkEdit, candidates: Map<string, Candidates>): boolean {
  if (edit.source === 'manual') return true
  const current = candidates.get(edit.cardKey)?.automatic
  return current?.source === edit.source && current.key === edit.candidate?.key && current.scoped === edit.candidate.scoped
}

// Consume the Markdown label and entire URL before looking for bare keys. Parentheses can be part of a path.
// Consume whole project keys too, so P-OPS-ENG-10 cannot contribute ENG-10.
const URL_START = /(\[[^\]]*\]\(\s*<?)?(\b[a-z]+:\/\/|\/\/|\blinear\.app\/)/
const KEY_TOKEN = '(?<![A-Z0-9])(?:P-(?:[A-Z0-9]+-)*\\d+|' + TICKET_ID + ')(?![A-Z0-9])'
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

function urlKey(url: string, workspaceSlug: string | null): string | null {
  const match = /^https:\/\/linear\.app\/([^/?#]+)\/issue\/([^/?#]+)/i.exec(url.replace(/[.,;:!')\]]+$/, ''))
  if (!match || !workspaceSlug || match[1] !== workspaceSlug) return null
  return match[2].toUpperCase()
}

export function isCandidateKey(key: unknown): key is string {
  return isTicketId(key) && key.length <= 64 && !key.startsWith('P-')
}

function candidates(row: OutsideRow, workspaceSlug: string | null, dedicated: boolean): Candidates {
  const title: Candidate[] = []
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
        key = urlKey(text.slice(start, tokens.lastIndex), workspaceSlug)
      } else key = match[0].toUpperCase()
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
    if (isCandidateKey(key) && (!ticket.url || urlKey(ticket.url, workspaceSlug) === key)) {
      created.push({ key, source: 'created', scoped: !!ticket.url })
    }
  }

  const strongest = title.length ? title : direct ? message : dedicated ? checkout : []
  const automatic = strongest.length && strongest.every(c => c.key === strongest[0].key) ? strongest[0] : null
  // Keep the winning source, allowing a later URL to prove membership for that same key.
  const suggestions = new Map<string, Candidate>()
  for (const candidate of [...title, ...message, ...checkout, ...created]) {
    const prior = automatic?.key === candidate.key ? automatic : suggestions.get(candidate.key)
    if (prior) prior.scoped ||= candidate.scoped
    else suggestions.set(candidate.key, candidate)
  }
  return { automatic, suggestions: [...suggestions.values()] }
}

/** Infer only from retained roots. A checkout used by two families is weak evidence even for its first user. */
export function linkCandidates(rows: OutsideRow[], workspaceSlug: string | null): Map<string, Candidates> {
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
    result.set(row.cardKey, candidates(row, workspaceSlug, dedicated))
  }
  return result
}
