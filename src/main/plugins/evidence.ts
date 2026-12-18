import { isRecord, isUuid } from '../../shared/guards'
import { isTicketId } from '../../shared/tickets'
import type { IssueMatch, Project } from '../../shared/linear'
import type { LinearBrowser } from '../linear/browse'
import type { ReferenceAdapter } from './homeReferences'
import { exactMatch, project } from '../linear/parse'

// Only a verified host read can name a destination. No guest URL, label, draft
// text or provider configuration can substitute for this evidence.
export function projectEvidence(slug: string | null) {
  const issues = new Map<string, IssueMatch>()
  const projects = new Map<string, Project>()
  const latest = new Map<string, number>()
  function remember(result: unknown, sequence = 0) {
    const observed = []
    if (!isRecord(result)) return []
    for (const row of Array.isArray(result.projects) ? result.projects : []) {
      const verified = project(row)
      projects.set(verified.id, verified)
    }
    for (const row of Array.isArray(result.issues) ? result.issues : [result]) {
      if (!isRecord(row) || !isTicketId(row.id) || !isUuid(row.uuid) || !Object.hasOwn(row,'title')) continue
      const id = row.uuid.toLowerCase()
      if ((latest.get(id) ?? -1) > sequence) continue
      latest.set(id, sequence)
      const verified = exactMatch(row, id)
      issues.delete(id)
      if (!verified) {
        observed.push({ id })
        continue
      }
      if (!slug || !verified.url?.startsWith('https://linear.app/' + slug + '/issue/')) delete verified.url
      issues.set(verified.id, verified)
      observed.push(verified.url ? { ...verified, url: verified.url } : { id })
    }
    return observed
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

/** The Linear profile already normalizes its approved reads in projectEvidence. */
export function linearReferences(resolve: LinearBrowser['resolve']): ReferenceAdapter {
  return {
    async resolve(scope, id, signal) {
      const result = await resolve(scope, [id], signal)
      const issue = result.kind === 'ok' && result.value.find(row => row.id === id)
      if (issue && issue.url) return { ...issue, url: issue.url }
    },
  }
}
