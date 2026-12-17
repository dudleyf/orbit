import { isRecord, isUuid, trimmedText } from '../../shared/guards'
import { isIssueNumber, type Scope } from '../../shared/linear'
import { isTicketId } from '../../shared/tickets'
import * as parse from '../linear/parse'
import type { Row } from '../linear/parse'
import type { Tool } from '../linear/reader'
import { ReadDenied, readProfile, type Rules } from './profiles'

export type Account = Scope & { workspaceSlug: string | null }
type Operation = Tool extends `linear.${infer Name}` ? Name : never

const match = ['id', 'uuid', 'title', 'projectId', 'url', 'status', 'statusType', 'archivedAt']
const issue = ['id', 'uuid', 'title', 'projectId', 'parentId', 'url', 'status', 'statusType', 'archivedAt']
const issueNumber = (value: unknown) => isIssueNumber(value) && !value.startsWith('P-')
const issueRef = (value: unknown) => isUuid(value) || (isTicketId(value) && issueNumber(value))

// The adapter is built into Orbit. Never merge rules or trust material from an installed package.
export function linearProfile() {
  const projects = new Set<string>()
  const rules: Record<Operation, Rules> = {
    get_workspace: { variants: [{}] },
    get_user: { variants: [{ query: 'me' }] },
    list_projects: { paged: true, variants: [
      { fields: ['id', 'uuid', 'name', 'lead', 'members'], includeArchived: false },
      // A project name is the sole free-text selector. It must come from verified issue detail.
      { query: value => typeof value === 'string' && projects.has(value), fields: ['id', 'uuid', 'name'], includeArchived: false },
    ] },
    get_project: { variants: [
      { query: isUuid, includeMilestones: true },
      { query: isUuid, includeMilestones: false },
    ] },
    list_issues: { paged: true, variants: [
      { project: isUuid, fields: issue, includeArchived: false },
      { assignee: 'me', fields: ['projectId'], includeArchived: false, limit: 250 },
      { query: issueNumber, fields: match, includeArchived: false },
    ] },
    get_issue: { variants: [
      { id: issueRef, fields: match },
      { id: isUuid, fields: ['uuid', 'projectId', 'archivedAt'] },
      { id: isUuid, fields: [...issue, 'description', 'project', 'relations', 'attachments'] },
      { id: issueRef, fields: [...issue, 'description'] },
    ] },
    list_comments: { paged: true, variants: [{ issueId: isUuid, orderBy: 'createdAt', limit: 6 }] },
  }
  const profile = readProfile(rules)

  function projectResult(row: unknown, user: string, catalog: boolean) {
    const project = parse.project(row)
    const { id: uuid, key: id, name } = project
    if (!catalog || !isRecord(row)) return { id, uuid, name }
    // Express membership with only the current user's UUID, never third-party names or addresses.
    const person = (item: unknown) => isRecord(item) && isUuid(item.id) ? item.id.toLowerCase() : undefined
    const members = Array.isArray(row.members) ? row.members.map(person) : []
    const lead = person(row.lead)
    const complete = (row.lead === null || lead !== undefined) && Array.isArray(row.members) && members.every(Boolean)
    const mine = lead === user || members.includes(user)
    return { id, uuid, name, ...(mine || complete ? { lead: null, members: mine ? [{ id: user }] : [] } : {}) }
  }

  function issueResult(row: unknown, args: Row, account: Account): Row | null {
    if (!isRecord(row) || !isUuid(row.uuid)) throw new Error('Invalid issue')
    const uuid = row.uuid.toLowerCase()
    if (args.id && (isUuid(args.id) ? args.id.toLowerCase() !== uuid : row.id !== args.id)) throw new ReadDenied()
    if (row.archivedAt !== null) {
      if (trimmedText(row.archivedAt) && args.id) return null
      throw new Error('Invalid archive status')
    }
    const projectId = parse.issueProject(row)
    if (isUuid(args.project) && projectId !== args.project.toLowerCase()) throw new ReadDenied()
    const fields = args.fields as string[]
    if (!fields.includes('id')) return { uuid, projectId, archivedAt: null }
    const item = parse.exactMatch(row, uuid)
    if (!item) throw new Error('Invalid issue')
    if (typeof args.query === 'string' && !parse.issueMatch(row, args.query)) return null
    const result: Row = {
      id: item.key, uuid, projectId, archivedAt: null, title: item.title, status: item.status, statusType: item.statusType,
    }
    if (item.url && account.workspaceSlug) {
      if (!item.url.startsWith(`https://linear.app/${account.workspaceSlug}/issue/`)) throw new ReadDenied()
      result.url = item.url
    }
    if (fields.includes('parentId')) {
      if (row.parentId !== null && !issueRef(row.parentId)) throw new Error('Invalid parent')
      result.parentId = row.parentId
    }
    if (fields.includes('description')) result.description = parse.description(row)
    if (fields.includes('project')) {
      const name = trimmedText(row.project)
      if (projectId && name) {
        if (projects.size >= 1024) projects.delete(projects.values().next().value!)
        projects.add(name)
        result.project = name
      }
      if (isRecord(row.relations) && Array.isArray(row.relations.blockedBy)) {
        result.relations = { blockedBy: row.relations.blockedBy.map(entry => {
          if (!isRecord(entry) || !isTicketId(entry.id) || !trimmedText(entry.title)) throw new Error('Invalid blocker')
          return { id: entry.id, title: entry.title }
        }) }
      }
      if (Array.isArray(row.attachments)) result.attachments = parse.pullRequests(row).map(url => ({ url }))
    }
    return result
  }

  function projectResponse(request: ReturnType<typeof profile.request>, data: Row, account: Account) {
    const { operation, args, next } = request
    function page<T>(field: string, project: (row: unknown) => T) {
      const result = parse.page(data, field, project)
      if (result.data.length > (typeof args.limit === 'number' ? args.limit : 250)) throw new Error('Excess rows')
      return { [field]: result.data.filter(row => row !== null), hasNextPage: !!result.nextCursor, ...next(result.nextCursor) }
    }
    switch (operation) {
      case 'get_workspace':
        return { id: account.workspaceId, ...(account.workspaceSlug && { url: 'https://linear.app/' + account.workspaceSlug }) }
      case 'get_user':
        return { id: account.userId }
      case 'list_projects':
        return page('projects', row => projectResult(row, account.userId, !args.query))
      case 'get_project': {
        if (!isUuid(args.query)) throw new ReadDenied()
        const brief = parse.projectBrief(data, args.query.toLowerCase(), account.workspaceSlug)
        return {
          id: brief.project.key, uuid: brief.project.id, name: brief.project.name, description: brief.description,
          status: { name: brief.status }, ...(account.workspaceSlug && { url: brief.url }),
          ...(args.includeMilestones === true && { milestones: parse.milestones(data) }),
        }
      }
      case 'list_issues':
        return page('issues', row => args.assignee ? { projectId: parse.issueProject(row) } : issueResult(row, args, account))
      case 'get_issue':
        return issueResult(data, args, account)
      case 'list_comments':
        return page('comments', parse.comment)
    }
  }

  return {
    tools: Object.keys(rules).map(name => `linear.${name}` as Tool),
    request: profile.request,
    projectResponse,
    clear() { projects.clear(); profile.clear() },
  }
}
