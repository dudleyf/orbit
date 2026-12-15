import { createHash } from 'node:crypto'
import type { Detail, Preview, Review, Target } from '../../shared/linear'
import { isRecord } from '../../shared/guards'
import { CONTEXT_OPENER } from '../../shared/orbitContext'
import { safeBlock, safeLine } from '../../shared/untrusted'

// Orbit budgets 128 KiB of UTF-8 for the entire reference, leaving room for the user's prompt.
// Measure after sanitizing and formatting so the preview is either complete or held.
const MAX_CONTEXT_BYTES = 128 * 1024
const line = (text: string): string => safeLine(text, Infinity)
const block = (text: string): string => safeBlock(text, Infinity)

const names = ['issue', 'state', 'project', 'parent path', 'description', 'parent summary', 'blockers', 'links', 'comments', 'omissions'] as const

/** Only hashes of the sections main actually displays may cross back over IPC. */
export function isReviewHashes(value: unknown): value is Review['hashes'] {
  if (!isRecord(value) || Object.keys(value).length !== names.length) return false
  return names.every(name => typeof value[name] === 'string' && /^[a-f0-9]{64}$/.test(value[name]))
}

function list(label: string, items: string[]): string {
  return items.length ? [label, ...items.map(line).sort().map(item => '- ' + item)].join('\n') : ''
}

export function preview(at: Target, detail: Detail): Preview {
  const { issue, project, parents } = detail
  if (issue.id !== at.issueId || issue.projectId !== project.id) throw new Error('Could not verify the Linear issue and project.')
  // The reader verified the account. A move can make the requested project out of date.
  const target = { workspaceId: at.workspaceId, userId: at.userId, projectId: project.id, issueId: issue.id }
  const url = line(issue.url)
  const missing = detail.missing.map(line).sort()
  const comments = detail.comments.slice(0, 5)
  const moreComments = detail.moreComments || detail.comments.length > comments.length

  const sections: Record<typeof names[number], string> = {
    issue: 'Linear issue: ' + line(issue.key) + ' ' + line(issue.title) + '\n' + url,
    state: 'Linear state: ' + line(issue.status),
    project: 'Project: ' + line(project.key) + ' ' + line(project.name),
    'parent path': parents.length ? 'Parent path: ' + parents.map(p => line(p.key) + ' ' + line(p.title)).join(' → ') : '',
    description: 'Description:\n' + block(detail.description),
    'parent summary': detail.parentSummary ? 'Parent summary:\n' + block(detail.parentSummary) : '',
    blockers: list('Blockers:', detail.blockers),
    links: list('Pull requests:', detail.links),
    comments: [
      ...(comments.length ? ['Latest comments (newest first):'] : []),
      ...comments.map(c => line(c.createdAt) + ' — ' + line(c.author) + '\n' + block(c.body)),
      ...(moreComments ? ['Earlier discussion: ' + url] : []),
    ].join('\n\n'),
    omissions: missing.length ? 'Unavailable from Linear: ' + missing.join(', ') : '',
  }
  const body = [...CONTEXT_OPENER, Object.values(sections).filter(Boolean).join('\n\n'), '</orbit_context>'].join('\n')
  if (Buffer.byteLength(body) > MAX_CONTEXT_BYTES) {
    throw new Error('This Linear context is too large to send (128 KiB maximum). Start from Home with a shorter excerpt.')
  }
  const hashes = Object.fromEntries(Object.entries(sections).map(([name, text]) => [name, createHash('sha256').update(text).digest('hex')]))
  return { review: { target, hashes }, body, missing, detail: { ...detail, missing, comments, moreComments } }
}

export { compare } from '../../shared/linear'
