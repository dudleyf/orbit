// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createConnector } from '../../../src/main/plugins/connector'
import * as codex from '../../../src/main/providers/codex/appServer'

const workspace = '12345678-0000-4000-8000-000000000001'
const user = '12345678-0000-4000-8000-000000000002'
const project = '12345678-0000-4000-8000-000000000003'
const issue = '12345678-0000-4000-8000-000000000004'
const query = { operation: 'list_projects', args: { fields: ['id', 'uuid', 'name', 'lead', 'members'], includeArchived: false } }
const detail = { operation: 'get_issue', args: {
  id: issue,
  fields: ['id', 'uuid', 'title', 'projectId', 'parentId', 'url', 'status', 'statusType', 'archivedAt', 'description', 'project', 'relations', 'attachments'],
} }
const row = { id: 'P-1', uuid: project, name: 'Bridge', members: [{ id: user, email: 'PRIVATE' }], lead: null, status: 'PRIVATE' }
const page = { projects: [row], hasNextPage: true, cursor: 'PRIVATE' }
const names = ['get_workspace', 'get_user', 'get_project', 'list_projects', 'get_issue', 'list_issues', 'list_comments']

function fake() {
  const control = new AbortController()
  const meta = { connector_id: 'linear', link_id: 'PRIVATE' }
  const tools = Object.fromEntries(names.map(name => ['linear.' + name, {
    name: 'linear.' + name, _meta: meta, annotations: { readOnlyHint: true, destructiveHint: false },
  }]))
  const account = { id: workspace, url: 'https://linear.app/sample', other: 'PRIVATE' }
  const self = { id: user, email: 'PRIVATE', isActive: true }
  const answer = vi.fn(async (_tool: string, _args: unknown): Promise<unknown> => page)
  const rpc = vi.fn<codex.Rpc>(async (method, params) => {
    if (method === 'config/read') return { config: { mcp_servers: { local: {} } } }
    if (method === 'thread/start') return { thread: { id: 'thread' } }
    if (method === 'mcpServerStatus/list') return { data: [{ name: 'codex_apps', tools }] }
    if (method !== 'mcpServer/tool/call') throw new Error('unexpected RPC')
    const { tool, arguments: args } = params as { tool: string; arguments: unknown }
    if (tool === 'linear.get_workspace') return { structuredContent: account }
    if (tool === 'linear.get_user') return { structuredContent: self }
    return { structuredContent: await answer(tool, args) }
  })
  const close = vi.fn(async () => {})
  vi.spyOn(codex, 'openAppServer').mockResolvedValue({ rpc, close, cwd: '/scratch' })
  const connector = createConnector(async () => '/codex', control.signal)
  return { control, connector, close, answer, rpc, tools, account, self, meta }
}

afterEach(() => { vi.restoreAllMocks() })

describe('scoped Codex connector', () => {
  it('uses one isolated ephemeral thread, exposes approved fields and closes it on revocation', async () => {
    const { connector, control, close, rpc, answer } = fake()
    expect(await connector.connect()).toEqual({ workspaceId: workspace, userId: user, workspaceSlug: 'sample' })
    expect(await connector.read({ operation: 'get_user', args: { query: 'me' } })).toEqual({ id: user })
    const result = await connector.read(query)
    expect(JSON.stringify(result)).not.toContain('PRIVATE')
    expect(result).toMatchObject({ projects: [{ members: [{ id: user }] }], hasNextPage: true })
    expect(answer).toHaveBeenCalledWith('linear.list_projects', query.args)
    expect(rpc).toHaveBeenCalledWith('thread/start', expect.objectContaining({
      ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never',
      config: expect.objectContaining({ mcp_servers: { local: { enabled: false } } }),
    }))
    expect(rpc.mock.calls.some(([method]) => method.startsWith('turn/'))).toBe(false)
    expect(codex.openAppServer).toHaveBeenCalledOnce()
    control.abort('PRIVATE')
    await expect(connector.verify()).rejects.toThrow(/^denied$/)
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['workspace', 'user', 'link', 'inactive', 'revoked', 'tool'])('drops a page after a %s change', async kind => {
    const { connector, account, self, control, answer, meta, tools, close } = fake()
    await connector.connect()
    const { cursor } = await connector.read(query) as { cursor: string }
    answer.mockImplementationOnce(async () => {
      if (kind === 'workspace') account.id = project
      if (kind === 'user') self.id = issue
      if (kind === 'link') meta.link_id = 'other'
      if (kind === 'inactive') self.isActive = false
      if (kind === 'revoked') control.abort('PRIVATE')
      if (kind === 'tool') tools['linear.list_projects'].annotations.readOnlyHint = false
      return { ...page, hasNextPage: false }
    })
    await expect(connector.read({ ...query, args: { ...query.args, cursor } })).rejects.toThrow(/^denied$/)
    expect(answer).toHaveBeenLastCalledWith('linear.list_projects', { ...query.args, cursor: 'PRIVATE' })
    await expect(connector.verify()).rejects.toThrow(/^denied$/)
    expect(close).toHaveBeenCalledOnce()
  })

  it('refuses missing tools, altered metadata and conflicting connections before identity calls', async () => {
    for (const kind of ['missing', 'hint', 'link']) {
      const { tools, connector, rpc } = fake()
      if (kind === 'missing') delete tools['linear.list_comments']
      if (kind === 'hint') tools['linear.get_user'].annotations.destructiveHint = true
      if (kind === 'link') tools['linear.get_user']._meta = { connector_id: 'other', link_id: 'PRIVATE' }
      await expect(connector.connect()).rejects.toThrow(kind === 'missing' ? /^unavailable$/ : /^denied$/)
      expect(rpc.mock.calls.some(([method]) => method === 'mcpServer/tool/call')).toBe(false)
    }
  })

  it('admits a text selector only after verifying the issue that returned it, stripping nested private fields', async () => {
    const named = { ...query, args: { ...query.args, fields: ['id', 'uuid', 'name'], query: row.name } }
    const initial = fake()
    await initial.connector.connect()
    await expect(initial.connector.read(named)).rejects.toThrow(/^denied$/)
    expect(initial.answer).not.toHaveBeenCalled()
    const { connector, answer, control } = fake()
    await connector.connect()
    answer.mockResolvedValueOnce({
      id: 'ABC-1', uuid: issue, title: 'Item', projectId: project, project: row.name, archivedAt: null, parentId: null,
      status: 'Private', description: 'Description', url: 'https://linear.app/sample/issue/ABC-1',
      relations: { other: 'PRIVATE', blockedBy: [{ id: 'ABC-2', title: 'Other', secret: 'PRIVATE' }] },
      attachments: [{ url: 'https://github.com/org/repo/pull/1?PRIVATE' }], secret: 'PRIVATE',
    })
    const result = await connector.read(detail)
    expect(JSON.stringify(result)).not.toContain('PRIVATE')
    expect(await connector.read(named)).toMatchObject({ projects: [{ id: 'P-1', name: row.name }] })
    control.abort()
  })

  it('treats a missing account or lost catalog as a revoked connection', async () => {
    const { connector, answer, self } = fake()
    await connector.connect()
    answer.mockImplementationOnce(async () => {
      self.id = project
      throw new Error('404 Not found PRIVATE')
    })
    await expect(connector.read(detail)).rejects.toThrow(/^denied$/)
    const catalog = fake()
    await catalog.connector.connect()
    catalog.answer.mockRejectedValueOnce(new Error('403 Forbidden PRIVATE'))
    await expect(catalog.connector.read(query)).rejects.toThrow(/^denied$/)
  })

  it('denies before launching a process when not connected or already revoked', async () => {
    const { connector } = fake()
    await expect(connector.read(query)).rejects.toThrow(/^denied$/)
    const revoked = fake()
    revoked.control.abort()
    await expect(revoked.connector.connect()).rejects.toThrow(/^denied$/)
    expect(codex.openAppServer).not.toHaveBeenCalled()
  })

  it('projects the verified brief, assignment, issue and comment shapes only', async () => {
    const { connector, answer, control } = fake()
    await connector.connect()
    answer.mockResolvedValueOnce({
      ...row, status: { name: 'Open', notes: 'PRIVATE' }, url: 'https://linear.app/sample/project/bridge',
      description: 'A safe crossing', milestones: [{ name: 'Finish', notes: 'PRIVATE' }],
    })
    const brief = await connector.read({ operation: 'get_project', args: { query: project, includeMilestones: true } })
    expect(brief).toMatchObject({ name: 'Bridge', milestones: [{ name: 'Finish' }], status: { name: 'Open' } })
    expect(JSON.stringify(brief)).not.toContain('PRIVATE')
    const item = { id: 'ABC-1', uuid: issue, title: 'Cross', projectId: project, archivedAt: null, parentId: null,
      status: 'Open', description: 'PRIVATE', url: 'https://linear.app/sample/issue/ABC-1' }
    answer.mockResolvedValue({ issues: [item], hasNextPage: false })
    const assigned = await connector.read({ operation: 'list_issues', args: {
      assignee: 'me', fields: ['projectId'], includeArchived: false, limit: 250,
    } })
    expect(assigned).toEqual({ issues: [{ projectId: project }], hasNextPage: false })
    const tree = await connector.read({ operation: 'list_issues', args: {
      project, fields: detail.args.fields.slice(0, 9), includeArchived: false,
    } })
    expect(JSON.stringify(tree)).not.toContain('PRIVATE')
    answer.mockResolvedValueOnce({ comments: [{ id: issue, body: 'Hello', author: { name: 'Test', email: 'PRIVATE' },
      createdAt: '2026-10-05' }], hasNextPage: false })
    const comments = await connector.read({ operation: 'list_comments', args: { issueId: issue, orderBy: 'createdAt', limit: 6 } })
    expect(comments).toEqual({ comments: [{ id: issue, body: 'Hello', author: 'Test', createdAt: '2026-10-05' }], hasNextPage: false })
    control.abort()
  })

  it('sanitizes provider failures', async () => {
    const { connector, answer, control } = fake()
    await connector.connect()
    answer.mockRejectedValueOnce(new Error('PRIVATE'))
    await expect(connector.read(query)).rejects.toThrow(/^transient$/)
    answer.mockRejectedValueOnce(new Error('404 Not found PRIVATE'))
    await expect(connector.read(detail)).rejects.toThrow(/^missing$/)
    control.abort()
  })
})
