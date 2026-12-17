import { isRecord, isUuid } from '../../shared/guards'
import { isTicketId } from '../../shared/tickets'
import type { IssueMatch, Project } from '../../shared/linear'
import { exactMatch, project } from '../linear/parse'

// Only a verified host read can name a destination. No guest URL, label, draft
// text or provider configuration can substitute for this evidence.
export function projectEvidence(slug: string | null) {
  const issues = new Map<string, IssueMatch>()
  const projects = new Map<string, Project>()
  function remember(result: unknown) {
    if (!isRecord(result)) return
    for (const row of Array.isArray(result.projects) ? result.projects : []) {
      const verified = project(row)
      projects.set(verified.id, verified)
    }
    for (const row of Array.isArray(result.issues) ? result.issues : [result]) {
      if (!isRecord(row) || !isTicketId(row.id) || !isUuid(row.uuid) || !Object.hasOwn(row,'title')) continue
      const verified = exactMatch(row, row.uuid)
      issues.delete(row.uuid.toLowerCase())
      if (!verified) continue
      if (!slug || !verified.url?.startsWith('https://linear.app/' + slug + '/issue/')) delete verified.url
      issues.set(verified.id, verified)
    }
  }
  function destination(input: unknown) {
    if (!isRecord(input) || !isUuid(input.projectId)) throw new Error('missing')
    const target = projects.get(input.projectId)
    if (!target) throw new Error('missing')
    if (input.issueId === undefined) return { project: target }
    const issue = isUuid(input.issueId) && issues.get(input.issueId)
    if (!issue || issue.projectId !== target.id) throw new Error('missing')
    return { project: target, issue }
  }
  return { issues, projects, remember, destination }
}
