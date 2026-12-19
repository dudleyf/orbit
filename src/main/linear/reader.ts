/** One short-lived Codex app-server per read. Only connector calls run on the thread, never a model turn. */
import { isUuid, trimmedText } from '../../shared/guards'
import type { Catalog, Detail, Issue, IssueMatch, Project, ProjectDetail, Scope, Selection, Target, VerifiedScope } from '../../shared/linear'
import { openAppServer, type Rpc, startEphemeralThread } from '../providers/codex/appServer'
import { allPages } from '../providers/codex/pages'
import type { ListMcpServerStatusResponse } from '../providers/codex/protocol/v2/ListMcpServerStatusResponse'
import { CODEX_APPS_SERVER, configuredMcpServers } from '../sites/chatgptSites'
import * as parse from './parse'
import { LinearAccessError, type Row } from './parse'

export { LinearAccessError }

export interface LinearReader {
  catalog(signal: AbortSignal): Promise<Catalog>
  verify(scope: Scope | undefined, signal: AbortSignal): Promise<VerifiedScope>
  resolve(scope: Scope, ids: string[], signal: AbortSignal): Promise<IssueMatch[]>
  lookup(scope: Scope, number: string, signal: AbortSignal): Promise<IssueMatch[]>
  issueProjects(scope: Scope, issueIds: string[], signal: AbortSignal): Promise<string[]>
  issues(at: Selection, signal: AbortSignal): Promise<Issue[]>
  detail(at: Target, signal: AbortSignal): Promise<Detail>
  projectDetail(at: Selection, signal: AbortSignal): Promise<ProjectDetail>
}

const ISSUE_FIELDS = ['id', 'uuid', 'title', 'projectId', 'parentId', 'url', 'status', 'statusType', 'archivedAt']
const MATCH_FIELDS = ['id', 'uuid', 'title', 'projectId', 'url', 'status', 'statusType', 'archivedAt']
export type Tool = 'linear.get_workspace' | 'linear.get_user' | 'linear.list_projects' | 'linear.get_project' | 'linear.list_issues' | 'linear.get_issue' | 'linear.list_comments'
type Call = (tool: Tool, args: Row) => Promise<Row>

// Even setup failures can contain private stderr. Translate transport errors before exposing them to the view.
async function transport<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof LinearAccessError) throw error
    throw parse.readError(error instanceof Error ? error.message : '')
  }
}

export async function connectLinear(rpc: Rpc, cwd: string, signal: AbortSignal) {
  const names = await configuredMcpServers(rpc)
  const threadId = await startEphemeralThread(rpc, cwd, Object.fromEntries(names.map(name => [name, false])))
  async function catalog() {
    signal.throwIfAborted()
    const status = await rpc('mcpServerStatus/list', { threadId, serverName: CODEX_APPS_SERVER, detail: 'toolsAndAuthOnly' }) as ListMcpServerStatusResponse
    const server = status.data.find(s => s.name === CODEX_APPS_SERVER)
    if (server?.authStatus === 'notLoggedIn' || server?.runtimeStatus === 'authenticationRequired') {
      throw new LinearAccessError('denied', 'Sign in to ChatGPT in Codex to use Linear.')
    }
    if (server?.toolsError) throw parse.readError(server.toolsError)
    return server?.tools
  }
  const tools = await catalog()
  const call: Call = async (tool, args) => {
    signal.throwIfAborted()
    if (!tools?.[tool]) throw new LinearAccessError('unavailable', 'Connect Linear in Codex to use this view.')
    const answer = await transport(signal, () => rpc('mcpServer/tool/call', { threadId, server: CODEX_APPS_SERVER, tool, arguments: args }))
    signal.throwIfAborted()
    return parse.result(answer)
  }
  return { call, tools, catalog }
}

export function createReader(binary: () => Promise<string | null>): LinearReader {
  async function read<T>(at: Scope | undefined, signal: AbortSignal, load: (call: Call, verified: VerifiedScope) => Promise<T>): Promise<T> {
    const bin = await transport(signal, binary)
    signal.throwIfAborted()
    if (!bin) throw new LinearAccessError('unavailable', 'Install Codex and connect Linear to use this view.')
    const server = await transport(signal, () => openAppServer(bin, signal, 'Orbit only reads Linear'))
    try {
      const { call } = await transport(signal, () => connectLinear(server.rpc, server.cwd, signal))
      const workspace = await call('linear.get_workspace', {})
      const scope = {
        workspaceId: parse.identity(workspace),
        userId: parse.identity(await call('linear.get_user', { query: 'me' })),
      }
      if (at && (scope.workspaceId !== at.workspaceId || scope.userId !== at.userId)) {
        throw new LinearAccessError('denied', 'The Linear account or workspace changed. Choose a project again.')
      }
      return await load(call, { scope, workspaceSlug: parse.workspaceSlug(workspace) })
    } finally {
      await server.close()
    }
  }
  return {
    verify: (at, signal) => read(at, signal, async (_, verified) => verified),
    catalog: signal => read(undefined, signal, async (call, { scope, workspaceSlug }) => {
      const [list, assigned] = await Promise.all([projects(call, undefined, scope.userId), assignedProjects(call, signal)])
      return { scope, workspaceSlug, projects: list.map(project => ({
        ...project, mine: assigned && (assigned.has(project.id) || project.mine),
      })) }
    }),
    lookup: (scope, number, signal) => read(scope, signal, async call => {
      const rows = await allPages('Linear issue matches', async cursor => {
        const result = await call('linear.list_issues', { query: number, fields: MATCH_FIELDS, includeArchived: false, ...(cursor && { cursor }) })
        return parse.page(result, 'issues', row => parse.issueMatch(row, number))
      })
      return parse.distinctMatches(rows.filter(row => row !== null))
    }),
    resolve: (scope, identifiers, signal) => read(scope, signal, async call => {
      const ids = [...new Set(identifiers)]
      const matches: IssueMatch[] = []
      for (let i = 0; i < ids.length; i += 4) {
        const batch = await Promise.all(ids.slice(i, i + 4).map(async id => {
          try {
            return parse.exactMatch(await call('linear.get_issue', { id, fields: MATCH_FIELDS }), id)
          } catch (error) {
            signal.throwIfAborted()
            // Workspace access succeeded. A single missing or private issue must not hide the others.
            if (error instanceof LinearAccessError && error.itemOnly) return null
            throw error
          }
        }))
        for (const match of batch) if (match) matches.push(match)
      }
      return parse.distinctMatches(matches)
    }),
    // A run keeps its issue UUID through project moves. Resolve just the working issues in one connection.
    issueProjects: (scope, issueIds, signal) => read(scope, signal, async call => {
      const projects = new Set<string>()
      const ids = [...new Set(issueIds)]
      for (let i = 0; i < ids.length; i += 4) {
        await Promise.all(ids.slice(i, i + 4).map(async id => {
          const row = await call('linear.get_issue', { id, fields: ['uuid', 'projectId', 'archivedAt'] })
          if (!isUuid(row.uuid) || row.uuid.toLowerCase() !== id || row.archivedAt === undefined) {
            throw new Error('Could not verify a working session’s issue.')
          }
          if (row.archivedAt !== null) return
          const project = parse.issueProject(row)
          if (project) projects.add(project)
        }))
      }
      return [...projects]
    }),
    issues: (at, signal) => read(at, signal, call => projectIssues(call, at.projectId)),
    detail: (at, signal) => read(at, signal, call => detail(call, at, signal)),
    projectDetail: (at, signal) => read(at, signal, async (call, { workspaceSlug }) => {
      if (!isUuid(at.projectId)) throw new Error('Invalid Linear project.')
      const brief = await projectBrief(call, at.projectId, workspaceSlug, signal)
      return { ...brief, issues: await projectIssues(call, at.projectId) }
    }),
  }
}

async function projectIssues(call: Call, projectId: string): Promise<Issue[]> {
  if (!isUuid(projectId)) throw new Error('Invalid Linear project.')
  const args = { project: projectId, fields: ISSUE_FIELDS, includeArchived: false }
  const rows = await allPages('Linear issues', async cursor => {
    const result = await call('linear.list_issues', { ...args, ...(cursor && { cursor }) })
    return parse.page(result, 'issues', parse.issue)
  })
  if (rows.some(row => row.projectId !== projectId)) throw new Error('Linear returned issues from a different project.')
  return parse.distinct(rows)
}

async function projectBrief(call: Call, projectId: string, workspaceSlug: string | null, signal: AbortSignal): Promise<Omit<ProjectDetail, 'issues'>> {
  let row: Row | undefined
  try {
    row = await call('linear.get_project', { query: projectId, includeMilestones: true })
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof LinearAccessError && !error.itemOnly) throw error
  }
  if (row) {
    const brief = parse.projectBrief(row, projectId, workspaceSlug)
    const milestones = parse.milestones(row)
    if (milestones !== null) return { ...brief, milestones }
  }
  // Including milestones can fail the whole call. Read and verify the brief independently before offering partial context.
  const brief = parse.projectBrief(await call('linear.get_project', { query: projectId, includeMilestones: false }), projectId, workspaceSlug)
  return { ...brief, milestones: null }
}

async function assignedProjects(call: Call, signal: AbortSignal): Promise<Set<string | null> | undefined> {
  try {
    return new Set(await allPages('Linear assignments', async cursor => {
      const result = await call('linear.list_issues', {
        assignee: 'me', fields: ['projectId'], includeArchived: false, limit: 250, ...(cursor && { cursor }),
      })
      return parse.page(result, 'issues', parse.issueProject)
    }))
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof LinearAccessError) throw error
    // The full picker is still usable, but an incomplete filter must not look like a complete list.
    return undefined
  }
}

async function projects(call: Call, query?: string, userId?: string): Promise<Project[]> {
  const fields = ['id', 'uuid', 'name']
  if (userId) fields.push('lead', 'members')
  const args = { fields, includeArchived: false, ...(query && { query }) }
  return parse.distinct(await allPages('Linear projects', async cursor => {
    const result = await call('linear.list_projects', { ...args, ...(cursor && { cursor }) })
    return parse.page(result, 'projects', row => userId ? parse.catalogProject(row, userId) : parse.project(row))
  }))
}

/** Read the sixth to tell whether there was earlier discussion. Page through ties at the cutoff before ranking by ID. */
async function comments(call: Call, issueId: string): Promise<Pick<Detail, 'comments' | 'moreComments'>> {
  const seen = new Set<string>()
  let cutoff: number | undefined
  const rows = await allPages('Linear comments', async cursor => {
    const result = await call('linear.list_comments', { issueId, orderBy: 'createdAt', limit: 6, ...(cursor && { cursor }) })
    const page = parse.page(result, 'comments', parse.comment)
    const data = page.data.filter(row => {
      if (seen.has(row.id)) return false
      seen.add(row.id)
      if (seen.size === 5) cutoff = Date.parse(row.createdAt)
      return true
    })
    const last = data.at(-1)
    const pastCutoff = last && cutoff !== undefined && Date.parse(last.createdAt) < cutoff
    return { data, nextCursor: pastCutoff ? null : page.nextCursor }
  })
  rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id))
  return { comments: rows.slice(0, 5).map(({ author, createdAt, body }) => ({ author, createdAt, body })), moreComments: rows.length > 5 }
}

async function detail(call: Call, at: Target, signal: AbortSignal): Promise<Detail> {
  if (!isUuid(at.issueId)) throw new Error('Invalid Linear issue identity.')
  const fields = [...ISSUE_FIELDS, 'description', 'project', 'relations', 'attachments']
  const data = await call('linear.get_issue', { id: at.issueId, fields })
  const issue = parse.issue(data)
  if (issue.id !== at.issueId) throw new Error('Linear returned a different issue.')
  const description = parse.description(data)
  // get_issue names the project but omits its key. Match by the live UUID, including after a move.
  const name = trimmedText(data.project)
  if (!name) throw new Error('Linear did not return the issue’s project.')
  const project = (await projects(call, name)).find(p => p.id === issue.projectId)
  if (!project) throw new LinearAccessError('denied', 'This issue’s Linear project is no longer accessible.')

  const missing: string[] = []
  async function optional<T>(label: string, load: () => T | Promise<T>, fallback: T): Promise<T> {
    try {
      return await load()
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof LinearAccessError && !error.itemOnly) throw error
      missing.push(label)
      return fallback
    }
  }

  const parents: Issue[] = []
  const visited = new Set([issue.id, issue.key])
  let parentSummary = ''
  let ref = issue.parent
  while (ref) {
    const id = ref
    const parent = await optional('Parent path', async () => {
      if (visited.has(id)) throw new Error('Cyclic parent path.')
      const row = await call('linear.get_issue', { id, fields: [...ISSUE_FIELDS, 'description'] })
      const item = parse.issue(row)
      if ((id !== item.id && id !== item.key) || visited.has(item.id) || visited.has(item.key)) throw new Error('Invalid parent path.')
      return { row, item }
    }, null)
    if (!parent) {
      if (!parents.length) missing.push('Parent summary')
      break
    }
    if (!parents.length) parentSummary = await optional('Parent summary', () => Array.from(parse.description(parent.row)).slice(0, 500).join(''), '')
    parents.push(parent.item)
    visited.add(parent.item.id).add(parent.item.key)
    ref = parent.item.parent
  }

  return {
    issue, description, project, parents: parents.reverse(), parentSummary, missing,
    blockers: await optional('Blockers', () => parse.blockers(data), []),
    links: await optional('Pull requests', () => parse.pullRequests(data), []),
    ...await optional('Comments', () => comments(call, issue.id), { comments: [], moreComments: false }),
  }
}
