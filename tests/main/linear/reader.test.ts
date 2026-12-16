// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { projectPreview } from '../../../src/main/linear/projectContext'
import * as codex from '../../../src/main/providers/codex/appServer'
import { createReader, LinearAccessError } from '../../../src/main/linear/reader'

const scope = { workspaceId: '00000000-0000-4000-8000-000000000001', userId: '00000000-0000-4000-8000-000000000002' }
const projectId = '00000000-0000-4000-8000-000000000003'
const otherId = '00000000-0000-4000-8000-000000000004'
const childUuid = '00000000-0000-4000-8000-0000000000ab'
const parentUuid = '00000000-0000-4000-8000-0000000000cd'
const at = { ...scope, projectId }
const target = { ...at, issueId: childUuid }
const signal = new AbortController().signal
const project = { id: 'P-ENG-1', uuid: projectId, name: 'Bridge', lead: null, members: [] }
const other = { id: 'P-ENG-2', uuid: otherId, name: 'Stairs', lead: null, members: [] }
const child = {
  id: 'ENG-10', uuid: childUuid, title: 'Railing', parentId: 'ENG-8', projectId,
  status: 'Todo', statusType: 'unstarted', archivedAt: null, url: 'https://linear.app/example/issue/ENG-10/railing',
}
const parent = { ...child, id: 'ENG-8', uuid: parentUuid, title: 'Frame', parentId: null, url: 'https://linear.app/example/issue/ENG-8' }
const later = { ...parent, id: 'ENG-12', uuid: otherId, title: 'Inspection', url: 'https://linear.app/example/issue/ENG-12' }
const brief = {
  ...project, description: 'Build a bridge.', status: { name: 'In Progress' }, url: 'https://linear.app/example/project/bridge/overview',
}
const milestone = { id: otherId, name: 'Public opening', description: 'Private milestone notes', targetDate: '2026-12-31', progress: '0%' }
const issueFields = ['id', 'uuid', 'title', 'projectId', 'parentId', 'url', 'status', 'statusType', 'archivedAt']
const json = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] })
const refusal = (text: string) => ({ isError: true, content: [{ type: 'text', text }] })
const tools = Object.fromEntries(['get_workspace', 'get_user', 'list_projects', 'get_project', 'list_issues', 'get_issue', 'list_comments'].map(name => ['linear.' + name, {}]))
type Args = Record<string, unknown>

/** Stub only the process boundary. The real thread lockdown, pagination and result parsing run against this server. */
function fake(answers: Record<string, (args: Args) => unknown> = {}, status: Args | Error = {}) {
  const methods: string[] = []
  const calls: Record<string, Args[]> = {}
  const handle: typeof answers = {
    'linear.get_workspace': () => json({ id: scope.workspaceId }),
    'linear.get_user': () => json({ id: scope.userId }),
    'linear.list_projects': () => json({ projects: [project], hasNextPage: false }),
    'linear.list_issues': () => json({ issues: [], hasNextPage: false }),
    ...answers,
  }
  const rpc = vi.fn<codex.Rpc>(async (method, params) => {
    methods.push(method)
    if (method === 'config/read') return { config: { mcp_servers: { local: {}, linear: {} } } }
    if (method === 'thread/start') return { thread: { id: 'th' } }
    if (method === 'mcpServerStatus/list') {
      if (status instanceof Error) throw status
      return { data: [{ name: 'codex_apps', tools, ...status }] }
    }
    const { tool, arguments: args, server, threadId } = params as { tool: string; arguments: Args; server: string; threadId: string }
    if (method !== 'mcpServer/tool/call' || server !== 'codex_apps' || threadId !== 'th') throw new Error('unexpected RPC')
    const list = (calls[tool] ??= [])
    list.push(args)
    if (!handle[tool]) throw new Error('unexpected tool ' + tool)
    return handle[tool](args)
  })
  const close = vi.fn(async () => {})
  vi.spyOn(codex, 'openAppServer').mockResolvedValue({ rpc, close, cwd: '/scratch' })
  return { reader: createReader(async () => '/codex'), methods, calls, rpc, close }
}

afterEach(() => { vi.restoreAllMocks() })

describe('Linear through Codex', () => {
  it.each([undefined, 'http://linear.app/example', 'https://linear.app.evil/example', 'https://user@linear.app/example',
    'https://linear.app/example/issue/ENG-1', 'https://linear.app/'])('does not infer workspace membership from %s', async url => {
    const { reader } = fake({ 'linear.get_workspace': () => json({ id: scope.workspaceId, url }) })
    expect(await reader.verify(scope, signal)).toEqual({ scope, workspaceSlug: null })
  })

  it('verifies identity once per batch, resolving only exact accessible keys and UUIDs including projectless issues', async () => {
    const { reader, calls, close } = fake({
      'linear.get_workspace': () => json({ id: scope.workspaceId, url: 'https://linear.app/our-space/' }),
      'linear.get_issue': ({ id }) => {
        if (id === 'ENG-20') return refusal('Not found PRIVATE')
        if (id === 'ENG-21') return json({ ...child, id, archivedAt: '2026-12-15' })
        return json(id === parentUuid ? { ...parent, projectId: null } : child)
      },
    })
    expect((await reader.catalog(signal)).workspaceSlug).toBe('our-space')
    expect(await reader.resolve(scope, ['ENG-10', 'ENG-10', parentUuid, 'ENG-20', 'ENG-21'], signal)).toEqual([
      { id: childUuid, key: child.id, title: child.title, projectId, url: child.url, status: child.status, statusType: child.statusType },
      { id: parentUuid, key: parent.id, title: parent.title, projectId: null, url: parent.url, status: parent.status, statusType: parent.statusType },
    ])
    expect(calls['linear.get_issue'].map(call => call.id)).toEqual(['ENG-10', parentUuid, 'ENG-20', 'ENG-21'])
    expect(calls['linear.get_issue'][0].fields).toEqual(expect.arrayContaining(['url', 'status', 'statusType']))
    expect(calls['linear.get_user']).toHaveLength(2)
    expect(close).toHaveBeenCalledTimes(2)
    await expect(reader.resolve({ ...scope, workspaceId: otherId }, [childUuid], signal)).rejects.toMatchObject({ kind: 'denied' })
    expect(calls['linear.get_issue']).toHaveLength(4)
  })

  it('does not substitute an issue with another UUID or a similar key', async () => {
    const { reader } = fake({ 'linear.get_issue': () => json(child) })
    expect(await reader.resolve(scope, ['ENG-1', parentUuid], signal)).toEqual([])
  })

  it.each(['401 Not authenticated', 'Unauthorized', 'Not signed in', 'Not connected'])('rejects the whole batch on authentication loss (%s)', async reason => {
    const { reader, close } = fake({ 'linear.get_issue': ({ id }) => id === child.id ? json(child) : refusal(reason + ' PRIVATE') })
    await expect(reader.resolve(scope, [child.id, parent.id], signal)).rejects.toMatchObject({
      kind: 'denied', message: expect.not.stringContaining('PRIVATE'),
    })
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['HTTP 403 Forbidden', 'HTTP 404 Not Found'])('omits only the inaccessible issue (%s)', async reason => {
    const { reader } = fake({ 'linear.get_issue': ({ id }) => id === child.id ? json(child) : refusal(reason) })
    expect(await reader.resolve(scope, [child.id, parent.id], signal)).toMatchObject([{ id: childUuid }])
  })

  it('resolves only linked issues to current projects in one scoped read, skipping archived or unassigned issues', async () => {
    const { reader, calls, close } = fake({
      'linear.get_issue': ({ id }) => json({
        uuid: id, archivedAt: id === parentUuid ? '2026-12-12' : null, projectId: id === otherId ? null : projectId,
      }),
    })
    expect(await reader.issueProjects(scope, [childUuid, parentUuid, otherId, childUuid], signal)).toEqual([projectId])
    expect(calls['linear.get_issue']).toHaveLength(3)
    expect(calls['linear.get_issue'][0]).toEqual({ id: childUuid, fields: ['uuid', 'projectId', 'archivedAt'] })
    expect(calls['linear.list_issues']).toBeUndefined()
    expect(close).toHaveBeenCalledOnce()
    await expect(reader.issueProjects({ ...scope, userId: otherId }, [childUuid], signal)).rejects.toMatchObject({ kind: 'denied' })
    expect(calls['linear.get_issue']).toHaveLength(3)
  })

  it('refuses a working project returned for a different issue', async () => {
    const { reader } = fake({ 'linear.get_issue': () => json(parent) })
    await expect(reader.issueProjects(scope, [childUuid], signal)).rejects.toThrow(/issue/)
  })

  it('uses only the locked-down read-only thread and pages the catalog under the connected identity', async () => {
    const { reader, calls, rpc, close } = fake({
      'linear.list_projects': ({ cursor }) => cursor
        ? { structuredContent: { projects: [other], hasNextPage: false } }
        : json({ projects: [project], hasNextPage: true, cursor: 'next' }),
    })
    await expect(reader.catalog(signal)).resolves.toEqual({
      scope, workspaceSlug: null,
      projects: [{ key: 'P-ENG-1', id: projectId, name: 'Bridge', mine: false }, { key: 'P-ENG-2', id: otherId, name: 'Stairs', mine: false }],
    })
    expect(rpc).toHaveBeenCalledWith('thread/start', {
      cwd: '/scratch', ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only',
      config: { notify: [], features: { hooks: false }, mcp_servers: { local: { enabled: false }, linear: { enabled: false } } },
    })
    expect(rpc).toHaveBeenCalledWith('mcpServerStatus/list', { threadId: 'th', serverName: 'codex_apps', detail: 'toolsAndAuthOnly' })
    expect(calls['linear.get_user']).toEqual([{ query: 'me' }])
    expect(calls['linear.list_projects']).toMatchObject([
      { fields: ['id', 'uuid', 'name', 'lead', 'members'], includeArchived: false }, { cursor: 'next', includeArchived: false },
    ])
    expect(close).toHaveBeenCalledOnce()
  })

  it('includes leads, members and any assigned issue across pages, without duplicating projects or sending member details', async () => {
    const me = { id: scope.userId, email: 'private@example.com' }
    const { reader, calls } = fake({
      'linear.list_projects': () => json({ projects: [
        { ...project, lead: me }, { ...other, members: [me] },
        { ...project, uuid: childUuid, id: 'P-3' }, { ...other, uuid: parentUuid, id: 'P-4', members: [{ id: otherId }] },
      ], hasNextPage: false }),
      'linear.list_issues': ({ cursor }) => cursor
        ? json({ issues: [{ projectId: childUuid }, { projectId: childUuid }], hasNextPage: false })
        : json({ issues: [{ projectId }, { projectId: null }], hasNextPage: true, cursor: 'more' }),
    })
    const result = await reader.catalog(signal)
    expect(result.projects.map(p => p.mine)).toEqual([true, true, true, false])
    expect(JSON.stringify(result)).not.toContain(me.email)
    expect(calls['linear.list_issues']).toMatchObject([
      { assignee: 'me', fields: ['projectId'], includeArchived: false }, { assignee: 'me', cursor: 'more' },
    ])
  })

  it('keeps all projects available on a transient assignment error but marks membership incomplete', async () => {
    const { reader } = fake({ 'linear.list_issues': () => refusal('Timeout') })
    const { projects } = await reader.catalog(signal)
    expect(projects[0].name).toBe('Bridge')
    expect(projects[0].mine).toBeUndefined()
  })

  it('reads text JSON, normalizes IDs and keeps the last page', async () => {
    const { reader, calls, methods, close } = fake({
      'linear.list_issues': ({ cursor }) => cursor
        ? json({ issues: [child, parent], hasNextPage: false })
        : json({ issues: [{ ...child, uuid: childUuid.toUpperCase() }], hasNextPage: true, cursor: 'more' }),
    })
    const issues = await reader.issues(at, signal)
    expect(issues.map(i => [i.key, i.parent])).toEqual([['ENG-10', 'ENG-8'], ['ENG-8', null]])
    expect(issues[0]!.id).toBe(childUuid)
    expect(issues.find(i => i.id === childUuid)!.key).toBe('ENG-10')
    expect(calls['linear.list_issues']).toMatchObject([
      { project: projectId, includeArchived: false, fields: issueFields }, { cursor: 'more', project: projectId, includeArchived: false, fields: issueFields },
    ])
    expect(methods).not.toContain('turn/start')
    expect(close).toHaveBeenCalledOnce()
  })

  it('builds the project preview from all pages, in numeric tree order inside one verified connection', async () => {
    const { reader, calls, close } = fake({
      'linear.get_project': () => json({ ...brief, milestones: [milestone] }),
      'linear.list_issues': ({ cursor }) => cursor
        ? json({ issues: [parent, { ...child, title: 'Migrate endpoints', status: 'Done', statusType: 'completed', description: 'Issue body' }], hasNextPage: false })
        : json({ issues: [later], hasNextPage: true, cursor: 'more' }),
    })
    const detail = await reader.projectDetail(at, signal)
    const { body } = projectPreview(at, detail)
    expect([...body.matchAll(/^( *)- (ENG-\d+) /gm)].map(m => [m[1].length, m[2]]))
      .toEqual([[0, 'ENG-8'], [2, 'ENG-10'], [0, 'ENG-12']])
    expect(body).toContain('  - ENG-10 Migrate endpoints · Done')
    expect(body).not.toContain('Issue body')
    expect(body).not.toContain('Private milestone notes')
    expect(detail.milestones).toEqual([{ name: 'Public opening', targetDate: '2026-12-31', progress: '0%' }])
    expect(calls['linear.get_user']).toEqual([{ query: 'me' }])
    expect(calls['linear.get_project']).toEqual([{ query: at.projectId, includeMilestones: true }])
    expect(calls['linear.list_issues']).toEqual([
      { project: at.projectId, includeArchived: false, fields: issueFields },
      { project: at.projectId, includeArchived: false, fields: issueFields, cursor: 'more' },
    ])
    expect(calls['linear.list_comments']).toBeUndefined()
    expect(close).toHaveBeenCalledOnce()
  })

  it('counts a verified project with no description, milestones or issues as complete', async () => {
    const { reader, calls } = fake({ 'linear.get_project': () => json({ ...brief, description: null, milestones: [] }) })
    const detail = await reader.projectDetail(at, signal)
    const empty = projectPreview(at, detail)
    expect(detail).toMatchObject({ description: '', milestones: [], issues: [] })
    expect(empty.missing).toEqual([])
    expect(calls['linear.get_project']).toHaveLength(1)
  })

  it('holds the whole project preview when the second issue page fails', async () => {
    const { reader, calls } = fake({
      'linear.get_project': () => json({ ...brief, milestones: [] }),
      'linear.list_issues': ({ cursor }) => cursor
        ? refusal('Timed out')
        : json({ issues: [later], hasNextPage: true, cursor: 'more' }),
    })
    await expect(reader.projectDetail(at, signal)).rejects.toThrow()
    expect(calls['linear.list_issues']).toHaveLength(2)
  })

  it.each([
    refusal('Timed out'), refusal('Forbidden'),
    json(brief), json({ ...brief, milestones: [{ id: otherId }] }),
  ])('marks only the failed milestone list after a verified brief read (%j)', async answer => {
    const { reader, calls, close } = fake({
      'linear.get_project': ({ includeMilestones }) => includeMilestones ? answer : json(brief),
    })
    const detail = await reader.projectDetail(at, signal)
    const partial = projectPreview(at, detail)
    expect(detail.milestones).toBeNull()
    expect(partial.missing).toEqual(['milestones'])
    expect(partial.body).toContain(brief.description)
    expect(calls['linear.get_project']).toEqual([
      { query: at.projectId, includeMilestones: true }, { query: at.projectId, includeMilestones: false },
    ])
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['workspaceId', 'userId'] as const)('projects never read outside their verified %s', async field => {
    const { reader, calls } = fake()
    await expect(reader.projectDetail({ ...at, [field]: otherId }, signal)).rejects.toMatchObject({ kind: 'denied' })
    expect(calls['linear.get_project']).toBeUndefined()
    expect(calls['linear.list_issues']).toBeUndefined()
  })

  it.each([true, false])('never returns a brief for a different project (includeMilestones: %s)', async includeMilestones => {
    const { reader, calls } = fake({
      'linear.get_project': ({ includeMilestones: include }) => include === includeMilestones
        ? json({ ...brief, uuid: otherId, milestones: [] })
        : refusal('Timed out'),
    })
    await expect(reader.projectDetail(at, signal)).rejects.toThrow(/project/)
    expect(calls['linear.list_issues']).toBeUndefined()
  })

  it.each([
    { description: undefined }, { status: 'In Progress' },
    { url: 'https://linear.app/other/project/bridge/overview' },
    { url: 'https://linear.app@example.com/example/project/bridge' },
  ])('requires a complete verified brief after a milestone failure (%j)', async override => {
    const { reader, calls } = fake({
      'linear.get_workspace': () => json({ id: scope.workspaceId, url: 'https://linear.app/example' }),
      'linear.get_project': ({ includeMilestones }) => includeMilestones ? refusal('Timed out') : json({ ...brief, ...override }),
    })
    await expect(reader.projectDetail(at, signal)).rejects.toThrow(/project/)
    expect(calls['linear.list_issues']).toBeUndefined()
  })

  it.each([true, false])('propagates authentication loss (includeMilestones: %s)', async includeMilestones => {
    const { reader, calls } = fake({
      'linear.get_project': ({ includeMilestones: include }) => include === includeMilestones
        ? refusal('401 Not authenticated PRIVATE')
        : refusal('Timed out'),
    })
    await expect(reader.projectDetail(at, signal)).rejects.toMatchObject({
      kind: 'denied', message: expect.not.stringContaining('PRIVATE'),
    })
    expect(calls['linear.get_project']).toHaveLength(includeMilestones ? 1 : 2)
    expect(calls['linear.list_issues']).toBeUndefined()
  })

  it('looks up the exact issue key across projects without matching a reference in another issue', async () => {
    const { reader, calls } = fake({
      'linear.list_issues': () => json({ issues: [parent, child], hasNextPage: false }),
    })
    expect(await reader.lookup(scope, 'ENG-10', signal)).toEqual([
      { id: childUuid, key: 'ENG-10', title: 'Railing', projectId, url: child.url, status: child.status, statusType: child.statusType },
    ])
    expect(calls['linear.list_issues']).toEqual([expect.objectContaining({ query: 'ENG-10', includeArchived: false, fields: expect.arrayContaining(['url', 'status', 'statusType']) })])
  })

  it('keeps exact numbers across teams and pages, including an unassigned issue', async () => {
    const { reader } = fake({
      'linear.list_issues': ({ cursor }) => cursor
        ? json({ issues: [{ ...parent, id: 'OPS-10', projectId: null }, { ...child, id: 'ENG-100' }], hasNextPage: false })
        : json({ issues: [child, parent, { ...child, id: 'OLD-10', archivedAt: '2026-01-01' }], hasNextPage: true, cursor: 'more' }),
    })
    expect(await reader.lookup(scope, '10', signal)).toEqual([
      { id: childUuid, key: 'ENG-10', title: 'Railing', projectId, url: child.url, status: child.status, statusType: child.statusType },
      { id: parentUuid, key: 'OPS-10', title: 'Frame', projectId: null, status: parent.status, statusType: parent.statusType },
    ])
  })

  it.each([parent.url, 'https://linear.app/example/issue/ENG-100',
    'https://linear.app:8080/example/issue/ENG-10', 'https://linear.app@elsewhere.example/example/issue/ENG-10',
  ])('keeps an exact match when optional metadata is invalid (%s)', async url => {
    const { reader } = fake({ 'linear.get_issue': () => json({ ...child, url, status: ' ', statusType: 'unknown' }) })
    const [match] = await reader.resolve(scope, [child.id], signal)
    expect(match).toMatchObject({ id: childUuid, key: child.id, title: child.title, projectId })
    expect(match?.url).toBeUndefined()
    expect(match?.status).toBeUndefined()
    expect(match?.statusType ?? null).toBeNull()
  })

  it('keeps exact matches across overlapping pages when optional metadata is unavailable or conflicts', async () => {
    const peer = { ...parent, id: 'OPS-10', url: 'https://linear.app/example/issue/OPS-10' }
    const { reader } = fake({
      'linear.list_issues': ({ cursor }) => cursor
        ? json({ issues: [child, { ...peer, url: peer.url + '/retitled', status: 'Ready for review' }], hasNextPage: false })
        : json({ issues: [{ ...child, url: parent.url, status: undefined, statusType: 'unknown' }, peer], hasNextPage: true, cursor: 'more' }),
    })
    expect(await reader.lookup(scope, '10', signal)).toEqual([
      { id: childUuid, key: child.id, title: child.title, projectId, url: child.url, status: child.status, statusType: child.statusType },
      { id: parentUuid, key: peer.id, title: peer.title, projectId, statusType: peer.statusType },
    ])
  })

  it('verifies the account before searching the workspace', async () => {
    const { reader, calls } = fake()
    await expect(reader.lookup({ ...scope, userId: otherId }, '10', signal)).rejects.toMatchObject({ kind: 'denied' })
    expect(calls['linear.list_issues']).toBeUndefined()
  })

  it('accepts a UUID parent reference', async () => {
    const { reader } = fake({ 'linear.list_issues': () => json({ issues: [{ ...child, parentId: parentUuid.toUpperCase() }], hasNextPage: false }) })
    expect((await reader.issues(at, signal))[0]!.parent).toBe(parentUuid)
  })

  it.each([
    ['missing cursor', json({ issues: [parent], hasNextPage: true })],
    ['repeated cursor', json({ issues: [parent], hasNextPage: true, cursor: 'more' })],
    ['missing page', json({ hasNextPage: false })],
    ['ambiguous final page', json({ issues: [] })],
    ['malformed JSON', { content: [{ type: 'text', text: '{' }] }],
  ])('a partial project never looks complete (%s)', async (_, second) => {
    const { reader, close } = fake({ 'linear.list_issues': ({ cursor }) => cursor ? second : json({ issues: [child], hasNextPage: true, cursor: 'more' }) })
    await expect(reader.issues(at, signal)).rejects.toThrow(/page|cursor/i)
    expect(close).toHaveBeenCalledOnce()
  })

  it.each([
    { uuid: 'bad' }, { projectId: otherId }, { parentId: 'bad' }, { url: parent.url },
    { url: 'https://linear.app/space/issue/ENG-100' }, { url: 'https://linear.app@other.example/space/issue/ENG-10' },
  ])('rejects a malformed or cross-project row %j', async change => {
    const { reader } = fake({ 'linear.list_issues': () => json({ issues: [{ ...child, ...change }], hasNextPage: false }) })
    await expect(reader.issues(at, signal)).rejects.toThrow()
  })

  it.each([
    { title: 'Conflicting title' }, { uuid: otherId }, { id: parent.id, url: parent.url },
  ])('rejects conflicting duplicate keys or UUIDs %j', async change => {
    const { reader } = fake({ 'linear.list_issues': () => json({ issues: [child, { ...child, ...change }], hasNextPage: false }) })
    await expect(reader.issues(at, signal)).rejects.toThrow(/conflict/i)
  })

  it.each([{ workspaceId: otherId }, { userId: otherId }])('rejects changed scope before reading issues %j', async change => {
    const { reader, calls } = fake()
    await expect(reader.issues({ ...at, ...change }, signal)).rejects.toMatchObject({ kind: 'denied' })
    expect(calls['linear.list_issues']).toBeUndefined()
  })

  it('distinguishes signed-out and missing connectors from transient discovery failures', async () => {
    const signedOut = fake({}, { authStatus: 'notLoggedIn' })
    await expect(signedOut.reader.catalog(signal)).rejects.toMatchObject({ kind: 'denied', message: expect.stringMatching(/sign/i) })
    expect(signedOut.close).toHaveBeenCalledOnce()
    expect(signedOut.methods).not.toContain('mcpServer/tool/call')
    await expect(fake({}, { tools: {} }).reader.catalog(signal)).rejects.toMatchObject({ kind: 'unavailable' })
    await expect(fake({}, { toolsError: '503' }).reader.catalog(signal)).rejects.not.toBeInstanceOf(LinearAccessError)
    await expect(createReader(async () => null).catalog(signal)).rejects.toMatchObject({ kind: 'unavailable' })
  })

  it.each(['401 Unauthorized', '503 Service Unavailable'])('sanitizes a rejected discovery RPC (%s) and closes the server', async reason => {
    const { reader, close } = fake({}, new Error(reason + ' PRIVATE'))
    const pending = reader.catalog(signal)
    if (reason.startsWith('401')) await expect(pending).rejects.toMatchObject({ kind: 'denied' })
    else await expect(pending).rejects.not.toBeInstanceOf(LinearAccessError)
    await expect(pending).rejects.toMatchObject({ message: expect.not.stringContaining('PRIVATE') })
    expect(close).toHaveBeenCalledOnce()
  })

  it('sanitizes initialization stderr and preserves a classified access failure', async () => {
    const { reader } = fake()
    const denied = new LinearAccessError('denied', 'Sign in again.')
    vi.mocked(codex.openAppServer).mockRejectedValueOnce(new Error('codex app-server exited: PRIVATE')).mockRejectedValueOnce(denied)
    await expect(reader.catalog(signal)).rejects.toMatchObject({ message: expect.not.stringContaining('PRIVATE') })
    await expect(reader.catalog(signal)).rejects.toBe(denied)
  })

  it('preserves cancellation during setup even if the RPC rejects with an authentication error', async () => {
    const { reader, rpc, close } = fake()
    const stop = new AbortController()
    rpc.mockImplementationOnce(async () => {
      stop.abort()
      throw new Error('401 Unauthorized PRIVATE')
    })
    await expect(reader.catalog(stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(close).toHaveBeenCalledOnce()
  })

  it('rejects malformed identity and refuses to expose raw connector errors', async () => {
    await expect(fake({ 'linear.get_user': () => json({ id: 'bad' }) }).reader.catalog(signal)).rejects.toThrow(/identity/i)
    await expect(fake({ 'linear.list_issues': () => refusal('403 forbidden PRIVATE') }).reader.issues(at, signal)).rejects.toMatchObject({
      kind: 'denied', message: expect.not.stringContaining('PRIVATE'),
    })
    await expect(fake({ 'linear.list_issues': () => refusal('Timeout reading ENG-403') }).reader.issues(at, signal)).rejects.not.toBeInstanceOf(LinearAccessError)
    await expect(fake({ 'linear.list_issues': () => refusal('HTTP 403') }).reader.issues(at, signal)).rejects.toMatchObject({ kind: 'denied' })
    await expect(fake({ 'linear.list_issues': () => refusal('Rate limited') }).reader.issues(at, signal)).rejects.not.toBeInstanceOf(LinearAccessError)
  })

  it('closes on cancellation even if the last page comes back', async () => {
    const stop = new AbortController()
    const { reader, close } = fake({ 'linear.list_projects': () => {
      stop.abort()
      return json({ projects: [], hasNextPage: false })
    } })
    await expect(reader.catalog(stop.signal)).rejects.toThrow()
    expect(close).toHaveBeenCalledOnce()
  })
})

const detail = { ...child, project: 'Bridge', description: 'Rail', attachments: [], relations: { blockedBy: [] }, parentId: null }
const comment = (id: string, minute: number) => ({ id, author: { name: 'Avery' }, createdAt: '2026-12-10T00:0' + minute + ':00Z', body: 'Comment ' + id })
const discussion = (comments: unknown[] = []) => json({ comments, hasNextPage: false })

describe('fresh Linear issue detail', () => {
  it('loads the entire description by UUID with root-first parents, blockers and only verified PRs', async () => {
    const description = 'Contents\n'.repeat(1000)
    const issue = {
      ...detail, description, parentId: 'ENG-8', assignee: null, relations: { blockedBy: [{ id: 'ENG-7', title: 'Materials' }] },
      attachments: [
        { url: 'https://github.com/org/repo/pull/10' }, { url: 'https://github.com.evil.example/org/repo/pull/11' },
        { url: 'https://email@example.org/org/repo/pull/12' }, { url: 'https://github.com/org/repo/issues/13' },
      ],
    }
    const root = { ...parent, id: 'ENG-1', uuid: otherId, url: 'https://linear.app/example/issue/ENG-1', description: 'Not the immediate parent' }
    const { reader, calls } = fake({
      'linear.get_issue': ({ id }) => json(id === childUuid ? issue : id === parent.id ? { ...parent, parentId: otherId, description: 'Frame plan' } : root),
      'linear.list_comments': () => discussion(),
    })
    const result = await reader.detail(target, signal)
    expect(result.description).toBe(description)
    expect(result.parents.map(i => i.key)).toEqual(['ENG-1', 'ENG-8'])
    expect(result.parentSummary).toBe('Frame plan')
    expect(result.blockers).toEqual([expect.stringMatching(/ENG-7.*Materials/)])
    expect(result.links).toEqual(['https://github.com/org/repo/pull/10'])
    expect(result.missing).toEqual([])
    expect(calls['linear.get_issue'][0]).toEqual({ id: childUuid, fields: [...issueFields, 'description', 'project', 'relations', 'attachments'] })
    expect(calls['linear.get_issue'].map(a => a.id)).toEqual([childUuid, 'ENG-8', otherId])
  })

  it('accepts a verified empty description and returns the actual project when the issue moved', async () => {
    const { reader } = fake({
      'linear.get_issue': () => json({ ...detail, description: null, projectId: otherId, project: 'Stairs' }),
      'linear.list_projects': () => json({ projects: [other], hasNextPage: false }),
      'linear.list_comments': () => discussion(),
    })
    const result = await reader.detail(target, signal)
    expect(result.project).toEqual({ id: otherId, key: 'P-ENG-2', name: 'Stairs' })
    expect(result.issue.projectId).toBe(otherId)
    expect(result.description).toBe('')
    expect(result.moreComments).toBe(false)
    expect(result.missing).toEqual([])
  })

  it.each([
    [{ uuid: parentUuid }, /issue|identity/i],
    [{ description: undefined }, /description/i],
    [{ projectId: null }, /project/i],
    [{ project: null }, /project/i],
    [{ archivedAt: '2026-12-10T00:00:00Z' }, /archived/i],
    [{ title: '' }, /title|issue/i],
  ] as const)('holds the draft when required issue data is unavailable %j', async (change, why) => {
    const { reader } = fake({ 'linear.get_issue': () => json({ ...detail, ...change }) })
    await expect(reader.detail(target, signal)).rejects.toThrow(why)
  })

  it('holds the draft on denied issue access', async () => {
    const { reader } = fake({ 'linear.get_issue': () => refusal('Permission denied') })
    await expect(reader.detail(target, signal)).rejects.toMatchObject({ kind: 'denied' })
  })

  it('invalidates a detail if authentication is lost reading optional comments', async () => {
    const { reader } = fake({
      'linear.get_issue': () => json(detail),
      'linear.list_comments': () => refusal('401 Not authenticated'),
    })
    await expect(reader.detail(target, signal)).rejects.toMatchObject({ kind: 'denied' })
  })

  it('follows comment cursors through a timestamp tie and retains only the five newest in deterministic order', async () => {
    const { reader, calls } = fake({
      'linear.get_issue': () => json(detail),
      'linear.list_comments': ({ cursor }) => cursor
        ? discussion([comment('b', 1), comment('a', 1), comment('g', 0)])
        : json({ comments: [comment('f', 5), comment('e', 4), comment('d', 3), comment('c', 2), comment('z', 1)], hasNextPage: true, cursor: 'older' }),
    })
    const result = await reader.detail(target, signal)
    expect(result.comments.map(c => c.body)).toEqual(['Comment f', 'Comment e', 'Comment d', 'Comment c', 'Comment a'])
    expect(result.comments[0]).toEqual({ author: 'Avery', createdAt: '2026-12-10T00:05:00Z', body: 'Comment f' })
    expect(result.moreComments).toBe(true)
    expect(calls['linear.list_comments']).toMatchObject([
      { issueId: childUuid, orderBy: 'createdAt' }, { issueId: childUuid, orderBy: 'createdAt', cursor: 'older' },
    ])
  })

  it('stops a cyclic path at the last accessible parent and marks unavailable supplements', async () => {
    const { reader, calls } = fake({
      'linear.get_issue': ({ id }) => json(id === childUuid
        ? { ...detail, parentId: parentUuid, attachments: undefined, relations: undefined }
        : { ...parent, parentId: child.id, description: 'a'.repeat(800) }),
      'linear.list_comments': () => refusal('Service unavailable'),
    })
    const result = await reader.detail(target, signal)
    expect(calls['linear.get_issue']).toHaveLength(2)
    expect(result.parents.map(i => i.key)).toEqual(['ENG-8'])
    expect(result.parentSummary.length).toBeLessThanOrEqual(500)
    expect(result.missing).toEqual(expect.arrayContaining(['Comments', 'Blockers', 'Pull requests', 'Parent path']))
  })

  it('marks a denied parent and an incomplete discussion as missing, without presenting a partial page', async () => {
    const { reader } = fake({
      'linear.get_issue': ({ id }) => id === childUuid ? json({ ...detail, parentId: parent.id }) : refusal('Forbidden'),
      'linear.list_comments': () => json({ comments: [comment('a', 3)], hasNextPage: true }),
    })
    const result = await reader.detail(target, signal)
    expect(result.parents).toEqual([])
    expect(result.comments).toEqual([])
    expect(result.missing).toEqual(expect.arrayContaining(['Parent path', 'Parent summary', 'Comments']))
  })
})
