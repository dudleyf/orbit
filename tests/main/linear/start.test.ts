// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { macOSBlocks } from '../../../src/main/folderGrant'
import { createBrowser } from '../../../src/main/linear/browse'
import { preview } from '../../../src/main/linear/context'
import { projectPreview } from '../../../src/main/linear/projectContext'
import { createReader, LinearAccessError, type LinearReader } from '../../../src/main/linear/reader'
import { invalidatePluginLaunches, startLinear, startProject } from '../../../src/main/linear/start'
import { runRows } from '../../../src/main/outside/file'
import { installation, invalidatePluginReview, prepareReview } from '../../../src/main/plugins/review'
import { PluginStore } from '../../../src/main/store/plugins'
import { PROJECT_GRANTS } from '../../../src/shared/plugins/manifest'
import { writeTestProfileTrust } from '../../../scripts/testProfileTrust'
import { dbPath } from '../../../src/main/paths'
import * as codexServer from '../../../src/main/providers/codex/appServer'
import { FakeAdapter } from '../../../src/main/providers/fake'
import { startSession, type SessionsDeps } from '../../../src/main/sessions'
import { openDb } from '../../../src/main/store/db'
import { cardLinks, saveCardLinks } from '../../../src/main/store/linearCardLinks'
import { findLaunch } from '../../../src/main/store/linearSessions'
import { getRun, runInstruction } from '../../../src/main/store/runs'
import { RunSupervisor } from '../../../src/main/supervisor'
import type { Detail, Launch, ProjectDetail, ProjectLaunch } from '../../../src/shared/linear'
import { linkCandidates } from '../../../src/shared/linearLinks'
import { DEFAULT_MODEL } from '../../../src/shared/models'
import { discovery } from '../../../src/renderer/linear/linkDiscovery'
import { deferred } from '../../deferred'

const scope = { workspaceId: randomUUID(), userId: randomUUID() }
const project = { id: randomUUID(), key: 'P-1', name: 'Example' }
const target = { ...scope, projectId: project.id, issueId: randomUUID() }
const detail: Detail = {
  issue: {
    id: target.issueId, key: 'ENG-1', title: 'Inspect changes', projectId: project.id,
    url: 'https://linear.app/example/issue/ENG-1', status: 'Todo', statusType: 'unstarted', parent: null,
  },
  description: 'Check this /deploy example', project, parents: [], parentSummary: '', blockers: [],
  links: [], missing: [], moreComments: false, comments: [],
}
const reviewed = preview(target, detail)
const at = { ...scope, projectId: project.id }
const projectDetail: ProjectDetail = {
  project, url: 'https://linear.app/example/project/example/overview', status: 'In Progress',
  description: 'Replace the weekly reporting pipeline.', milestones: [], issues: [
    detail.issue,
    { ...detail.issue, id: randomUUID(), key: 'ENG-2', title: 'Ship it', parent: detail.issue.id },
  ],
}
const projectReviewed = projectPreview(at, projectDetail)
let deps: SessionsDeps
let claude: FakeAdapter
let codex: FakeAdapter
let request: Launch
let projectRequest: ProjectLaunch
let reader: LinearReader
let controller: AbortController
let root: string

function open() {
  const db = openDb(dbPath())
  claude = new FakeAdapter('claude')
  codex = new FakeAdapter('codex')
  const supervisor = new RunSupervisor(db, { claude, codex, gemini: new FakeAdapter('gemini'), dot: new FakeAdapter('dot') }, () => {})
  deps = { db, supervisor, home: root, sources: [], folderChecks: macOSBlocks(async () => {}) }
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orbit-linear-start-'))
  process.env['ORBIT_HOME'] = root
  open()
  reader = {
    verify: async () => ({ scope, workspaceSlug: 'example' }),
    resolve: async () => [],
    catalog: async () => ({ scope, projects: [project] }),
    lookup: async () => [],
    issueProjects: async () => [],
    issues: async () => [detail.issue],
    detail: async () => detail,
    projectDetail: vi.fn(async () => projectDetail),
  }
  request = {
    requestId: randomUUID(), review: reviewed.review, acceptMissing: false,
    input: { provider: 'claude', model: 'claude-opus-5-5', effort: null, fast: false, permissionProfile: 'auto', folder: root, text: '  Inspect /simplify  ' },
  }
  projectRequest = {
    requestId: randomUUID(), review: projectReviewed.review, acceptMissing: false,
    input: { ...request.input, provider: 'codex', model: DEFAULT_MODEL.codex.model, text: '  Review /simplify  ' },
  }
  controller = new AbortController()
})

afterEach(() => {
  deps.db.close()
  delete process.env['ORBIT_HOME']
  rmSync(root, { recursive: true, force: true })
})

const send = (over: Partial<Launch> = {}) => startLinear(deps, reader, { ...request, ...over }, controller.signal)
const sendProject = (over: Partial<ProjectLaunch> = {}) => startProject(deps, reader, { ...projectRequest, ...over }, controller.signal)
const rows = () => runRows(deps.db, root, [])

it('creates one run after a lost project reply, even after the card is moved and Orbit reopens', async () => {
  const duplicate = { requestId: projectRequest.requestId.toUpperCase() }
  const [first, concurrent] = await Promise.all([sendProject(), sendProject(duplicate)])
  expect(concurrent).toEqual(first)
  expect(rows()).toHaveLength(1)
  const [row] = rows()
  expect(first).toEqual({ kind: 'ok', value: { kind: 'created', runId: row.id } })
  expect(findLaunch(deps.db, projectRequest.requestId)?.directProjectId).toBe(project.id)
  expect(runInstruction(deps.db, row.id)).toBe(projectRequest.input.text)
  expect(row.firstMessage).toBe(projectRequest.input.text.trim())
  expect(codex.callsOf('start')).toMatchObject([{ firstMessage: projectRequest.input.text + '\n\n' + projectReviewed.body }])
  const book = cardLinks(deps.db, scope)
  expect(book.entries[row.cardKey]).toMatchObject({ primary: null, directProjectId: project.id })
  expect(linkCandidates([row], 'example').get(row.cardKey)?.suggestions).toEqual([])
  const pages = { displayed: projectDetail.issues, pinned: projectDetail.issues }
  expect(discovery(book, linkCandidates([row], 'example'), pages, new Map(), true, undefined, [])).toMatchObject({ ids: [], edits: [] })
  const otherProject = randomUUID()
  saveCardLinks(deps.db, scope, {
    cardKey: row.cardKey, source: 'manual', primary: null, related: [], directProjectId: otherProject,
    expectedRevision: 0, expectedLaunchRunId: row.id,
  })
  expect(cardLinks(deps.db, scope).entries[row.cardKey]).toMatchObject({ directProjectId: otherProject })
  deps.db.close()
  open()
  const read = vi.spyOn(reader, 'projectDetail').mockRejectedValue(new Error('Project gone'))
  const catalog = vi.spyOn(reader, 'catalog').mockRejectedValue(new Error('Project list failed'))
  const verify = vi.spyOn(reader, 'verify')
  expect(await sendProject(duplicate)).toEqual(first)
  expect(verify).toHaveBeenCalledExactlyOnceWith(scope, controller.signal)
  expect(catalog).not.toHaveBeenCalled()
  const wrongProject = await sendProject({ review: {
    ...projectRequest.review, target: { ...projectRequest.review.target, projectId: otherProject },
  } })
  expect(wrongProject.kind).toBe('denied')
  expect(await send({ requestId: projectRequest.requestId })).toMatchObject({ kind: 'denied' })
  expect(read).not.toHaveBeenCalled()
  expect(rows()).toHaveLength(1)
  expect(codex.callsOf('start')).toEqual([])
  expect(claude.callsOf('start')).toEqual([])
})

it('shares request serialization when an issue and a project launch race', async () => {
  const [issue, projectLaunch] = await Promise.all([send(), sendProject({ requestId: request.requestId })])
  expect([issue.kind, projectLaunch.kind].sort()).toEqual(['denied', 'ok'])
  expect(rows()).toHaveLength(1)
  expect(claude.callsOf('start').length + codex.callsOf('start').length).toBe(1)
})

it('asks for a new review before milestone consent when project context changes', async () => {
  const updated = { ...projectDetail, milestones: null, description: 'New brief' }
  reader.projectDetail = async () => updated
  const fresh = projectPreview(at, updated)
  expect(await sendProject({ acceptMissing: true })).toEqual({ kind: 'ok', value: {
    kind: 'changed', preview: fresh, sections: ['description', 'milestones', 'omissions'],
  } })
  expect(await sendProject({ review: fresh.review })).toEqual({ kind: 'ok', value: { kind: 'partial', preview: fresh } })
  expect(rows()).toEqual([])
  expect(await sendProject({ review: fresh.review, acceptMissing: true })).toMatchObject({ kind: 'ok', value: { kind: 'created' } })
  expect(codex.callsOf('start')).toMatchObject([{ firstMessage: projectRequest.input.text + '\n\n' + fresh.body }])
})

it('returns only a verified project link when context exceeds the limit and withholds inaccessible details', async () => {
  const browser = createBrowser(reader)
  reader.projectDetail = async () => ({ ...projectDetail, description: '🙂'.repeat(33_000) })
  const oversized = { kind: 'transient', message: expect.stringMatching(/too large.*128 KiB/i), projectUrl: projectDetail.url }
  expect(await browser.projectPreview(at)).toEqual(oversized)
  expect(await sendProject()).toEqual(oversized)
  reader.projectDetail = async () => { throw new LinearAccessError('denied', 'Lost access') }
  expect(await browser.projectPreview(at)).toEqual({ kind: 'denied', message: 'Lost access' })
  expect(await sendProject({ acceptMissing: true })).toEqual({ kind: 'denied', message: 'Lost access' })
  reader.projectDetail = async () => { throw new Error('Issue page unavailable') }
  expect(await sendProject({ acceptMissing: true })).toEqual({ kind: 'transient', message: 'Issue page unavailable' })
  expect(rows()).toEqual([])
  expect(codex.callsOf('start')).toEqual([])
  await browser.dispose()
  expect(await browser.projectPreview(at)).toMatchObject({ kind: 'unavailable' })
})

it('withholds a project preview whose reader completes during quit', async () => {
  const browser = createBrowser(reader)
  const detail = deferred<ProjectDetail>()
  reader.projectDetail = () => detail.promise
  const pending = browser.projectPreview(at)
  const closed = browser.dispose()
  detail.resolve(projectDetail)
  expect(await pending).toEqual({ kind: 'unavailable', message: 'Orbit is closing.' })
  await closed
})

it('rolls back a failed project receipt and a quit during folder or model checks', async () => {
  deps.db.exec("CREATE TRIGGER refuse_link BEFORE INSERT ON linear_session_links BEGIN SELECT RAISE(ABORT, 'Link refused'); END")
  expect(await sendProject()).toMatchObject({ kind: 'transient' })
  expect(rows()).toEqual([])
  deps.db.exec('DROP TRIGGER refuse_link')
  const browser = createBrowser(reader)
  let closed: Promise<void> | undefined
  codex.checkModel = async () => { closed = browser.dispose() }
  expect(await browser.startProject(deps, projectRequest)).toMatchObject({ kind: 'unavailable' })
  await closed
  expect(rows()).toEqual([])
  expect(findLaunch(deps.db, projectRequest.requestId)).toBeNull()
  expect(codex.callsOf('start')).toEqual([])
})

it('verifies both current account IDs before a project receipt can be replayed', async () => {
  expect(await sendProject()).toMatchObject({ kind: 'ok', value: { kind: 'created' } })
  for (const field of ['workspaceId', 'userId']) {
    const review = { ...projectReviewed.review, target: { ...projectReviewed.review.target, [field]: randomUUID() } }
    expect(await sendProject({ review })).toMatchObject({ kind: 'denied' })
    reader.verify = async () => ({ scope: { ...scope, [field]: randomUUID() }, workspaceSlug: 'example' })
    expect(await sendProject()).toMatchObject({ kind: 'denied' })
  }
  expect(reader.projectDetail).toHaveBeenCalledTimes(1)
  expect(codex.callsOf('start')).toHaveLength(1)
})

it('serializes duplicate sends, recovers a lost response after reopening, and permits another launch for the same issue', async () => {
  const startRun = vi.spyOn(deps.supervisor, 'startRun')
  const [first, concurrent] = await Promise.all([send(), send()])
  const runId = rows()[0]?.id
  expect(first).toEqual({ kind: 'ok', value: { kind: 'created', runId: expect.any(String) } })
  expect(concurrent).toEqual(first)
  expect(startRun).toHaveBeenCalledTimes(1)
  expect(runInstruction(deps.db, runId)).toBe(request.input.text)
  expect(claude.callsOf('start')[0].firstMessage).toBe(request.input.text + '\n\n' + reviewed.body)
  deps.db.close()
  open()
  // Recovery must not require the original issue to still be available.
  const read = vi.spyOn(reader, 'detail').mockRejectedValueOnce(new Error('Item gone'))
  expect(await send()).toEqual(first)
  expect(read).not.toHaveBeenCalled()
  expect(claude.calls).toEqual([])
  read.mockRestore()
  const other = await send({ requestId: randomUUID() })
  expect(other).toMatchObject({ kind: 'ok', value: { kind: 'created', runId: expect.any(String) } })
  expect(other).not.toEqual(first)
  expect(rows().map(r => r.linear?.issueId)).toEqual([target.issueId, target.issueId])
  const home = await startSession(deps, { ...request.input, text: 'Also inspect ENG-1' })
  expect(rows().find(r => r.id === home.id)).not.toHaveProperty('linear')
})

it('returns a committed run on retry while its provider is still starting', async () => {
  const entered = deferred<string>()
  const release = deferred()
  claude.emitRunStarted = false
  claude.beforeStartResolves = ({ runId }) => {
    entered.resolve(runId)
    return release.promise
  }
  const first = send()
  const runId = await entered.promise
  const expected = { kind: 'ok', value: { kind: 'created', runId } }
  try {
    expect(getRun(deps.db, runId)?.nativeRef).toBeNull()
    expect(rows()[0].linear?.issueId).toBe(target.issueId)
    // SQLite and the fake account read are synchronous or microtasks. A retry queued behind release cannot finish.
    const pending = new Promise(resolve => setImmediate(() => resolve('waiting for the adapter')))
    expect(await Promise.race([send(), pending])).toEqual(expected)
    expect(claude.callsOf('start')).toHaveLength(1)
    expect(getRun(deps.db, runId)?.nativeRef).toBeNull()
  } finally {
    release.resolve()
    expect(await first).toEqual(expected)
  }
})

it('withholds a receipt from another scope or issue and verifies the current identity before replay', async () => {
  await send()
  for (const field of ['workspaceId', 'userId', 'issueId']) {
    const review = { ...request.review, target: { ...target, [field]: randomUUID() } }
    expect(await send({ review })).toMatchObject({ kind: 'denied' })
  }
  for (const field of ['workspaceId', 'userId']) {
    reader.verify = async () => ({ scope: { ...scope, [field]: randomUUID() }, workspaceSlug: 'example' })
    expect(await send()).toMatchObject({ kind: 'denied' })
  }
  expect(claude.callsOf('start')).toHaveLength(1)
})

it('holds stale, moved and incomplete previews, sending only the accepted fresh body', async () => {
  const updated = { ...detail, description: 'Fresh text', missing: ['Comments'] }
  const moved = { ...project, id: randomUUID() }
  reader.detail = async () => ({ ...updated, project: moved, issue: { ...detail.issue, projectId: moved.id } })
  expect(await send()).toMatchObject({ kind: 'ok', value: { kind: 'moved', target: { ...target, projectId: moved.id } } })
  reader.detail = async () => updated
  expect(await send({ acceptMissing: true })).toMatchObject({ kind: 'ok', value: { kind: 'changed', sections: ['description', 'omissions'] } })
  const fresh = preview(target, updated)
  expect(await send({ review: fresh.review })).toEqual({ kind: 'ok', value: { kind: 'partial', preview: fresh } })
  expect(rows()).toEqual([])
  expect(await send({ review: fresh.review, acceptMissing: true })).toMatchObject({ kind: 'ok', value: { kind: 'created' } })
  expect(claude.callsOf('start')).toMatchObject([{ firstMessage: request.input.text + '\n\n' + fresh.body }])
})

it('returns access loss and oversize errors without storing a run or an unsent preview', async () => {
  reader.detail = async () => { throw new LinearAccessError('denied', 'Lost access') }
  expect(await send()).toEqual({ kind: 'denied', message: 'Lost access' })
  reader.detail = async () => ({ ...detail, description: '🙂'.repeat(33_000) })
  expect(await send()).toMatchObject({ kind: 'transient', message: expect.stringMatching(/too large/i) })
  expect(rows()).toEqual([])
  expect(deps.db.prepare('SELECT * FROM settings').all()).toEqual([])
})

it('refuses a missing working folder before creating a run and permits a corrected retry', async () => {
  const input = { ...request.input, folder: join(root, 'missing') }
  expect(await send({ input })).toMatchObject({ kind: 'transient', message: expect.stringMatching(/folder not found/i) })
  expect(rows()).toEqual([])
  expect(await send()).toMatchObject({ kind: 'ok', value: { kind: 'created' } })
})

it('rolls back a failed link insert before any provider receives the message', async () => {
  deps.db.exec("CREATE TRIGGER refuse_link BEFORE INSERT ON linear_session_links BEGIN SELECT RAISE(ABORT, 'Link refused'); END")
  expect(await send()).toMatchObject({ kind: 'transient' })
  expect(rows()).toEqual([])
  expect(claude.calls).toEqual([])
})

it('rolls back if cancelled while the supervisor is checking the model', async () => {
  claude.checkModel = async () => controller.abort()
  expect(await send()).toMatchObject({ kind: 'unavailable' })
  expect(rows()).toEqual([])
  expect(claude.calls).toEqual([])
})

it('recovers a committed launch and its attachment after the supervisor loses the acknowledgement', async () => {
  const startRun = deps.supervisor.startRun.bind(deps.supervisor)
  deps.supervisor.startRun = async (...args) => {
    await startRun(...args)
    throw new Error('Lost response')
  }
  const input: Launch['input'] = { ...request.input, images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }] }
  const first = await send({ input })
  expect(first).toEqual({ kind: 'ok', value: { kind: 'created', runId: rows()[0].id } })
  expect(await send({ input })).toEqual(first)
  const calls = claude.callsOf('start')
  expect(calls).toHaveLength(1)
  expect(existsSync(calls[0].images![0].path)).toBe(true)
})

it('opens the actual failed run after provider startup fails, without running it again', async () => {
  claude.startError = new Error('Provider unavailable')
  const first = await send()
  const runId = rows()[0].id
  expect(first).toEqual({ kind: 'ok', value: { kind: 'created', runId } })
  expect(getRun(deps.db, runId)?.status).toBe('failed')
  expect(await send()).toEqual(first)
  expect(claude.callsOf('start')).toHaveLength(1)
})

it('recovers a plugin request once after restart, preserving a manual correction and rejecting erased origins', async () => {
  const { projectRecords } = await import('../../../src/main/plugins/records')
  const { publicRef } = await import('../../../src/main/plugins/cards')
  const source = '101:202:linear-for-orbit'
  const owner = {}
  writeTestProfileTrust(join(root, 'connector-trust'))
  deps.db.prepare('INSERT INTO plugin_installations(plugin_id,state) VALUES(?,?)').run('linear-for-orbit',JSON.stringify({
    enabled:true, active:{ source:{repositoryId:'101',ownerId:'202',pluginId:'linear-for-orbit'},manifest:{grants:PROJECT_GRANTS},digest:'a'.repeat(64) },
  }))
  const draft = {source,approvalRevision:'a'.repeat(64) + ':0',requestId:request.requestId,provider:request.input.provider,model:request.input.model}
  const prepared = await prepareReview(deps.db, owner, draft, async () => ({kind:'ok',value:reviewed}))
  expect(prepared.kind).toBe('ok')
  const deliver = () => startLinear({...deps,pluginOwner:owner,pluginSource:source},reader,request,controller.signal)
  const [first,retry] = await Promise.all([deliver(),deliver()])
  expect(first).toMatchObject({kind:'ok',value:{kind:'created'}})
  expect(retry).toEqual(first)
  expect(claude.callsOf('start')).toHaveLength(1)
  const rootRef = publicRef(source,rows()[0]!.cardKey)
  const correction = {source:'manual',primary:null,directProjectId:randomUUID(),related:[],order:12,revision:1}
  projectRecords(deps.db,source,scope).save({revision:0,book:{entries:{[rootRef]:correction}}},new Set([rootRef]),new Map())
  deps.db.close()
  open()
  expect(await deliver()).toEqual(first)
  expect(rows()).toHaveLength(1)
  expect(projectRecords(deps.db,source,scope).current().book.entries[rootRef]).toEqual(correction)
  expect(claude.callsOf('start')).toHaveLength(0)
  new PluginStore(deps.db,join(root,'plugins')).remove('linear-for-orbit')
  expect(await deliver()).toMatchObject({kind:'denied'})
  expect(rows()).toHaveLength(1)
})

it('stops a reviewed Send held during account verification across revoke and reapproval', async () => {
  const owner = {}
  const store = new PluginStore(deps.db, join(root, 'plugins'))
  const source = '101:202:linear-for-orbit'
  writeTestProfileTrust(join(root, 'connector-trust'))
  deps.db.prepare('INSERT INTO plugin_installations(plugin_id,state) VALUES(?,?)').run('linear-for-orbit', JSON.stringify({
    enabled: true, active: { source: { repositoryId: '101', ownerId: '202', pluginId: 'linear-for-orbit' },
      manifest: { grants: PROJECT_GRANTS }, digest: 'a'.repeat(64) }, approval: { kind: 'signed' },
  }))
  const original = store.list()[0]!
  const approvalRevision = installation(deps.db, source)
  const { provider, model } = request.input
  const draft = { source, approvalRevision, requestId: request.requestId, provider, model }
  expect(await prepareReview(deps.db, owner, draft, async () => ({ kind: 'ok', value: reviewed }))).toMatchObject({ kind: 'ok' })

  const reached = deferred<AbortSignal>()
  const verified = deferred<{ scope: typeof scope; workspaceSlug: string }>()
  reader.verify = async (_scope, signal) => {
    reached.resolve(signal)
    return verified.promise
  }
  const startRun = vi.spyOn(deps.supervisor, 'startRun')
  const pluginDeps = { ...deps, pluginSource: source, pluginOwner: owner, pluginApprovalRevision: approvalRevision }
  const pending = startLinear(pluginDeps, reader, request, controller.signal)
  const signal = await reached.promise
  store.save({ ...original, approval: { kind: 'revoked' } })
  invalidatePluginReview(deps.db, source)
  expect(signal.aborted).toBe(true)
  store.save(original)
  verified.resolve({ scope, workspaceSlug: 'example' })
  expect(await pending).toMatchObject({ kind: 'denied' })
  expect(await startLinear(pluginDeps, reader, request, controller.signal)).toMatchObject({ kind: 'denied' })
  expect(startRun).not.toHaveBeenCalled()
  expect(rows()).toEqual([])
})

it('cancels a committed receipt lookup when trust is revoked before verifying the user', async () => {
  const owner = {}
  const source = '101:202:linear-for-orbit'
  const store = new PluginStore(deps.db, join(root, 'plugins'))
  writeTestProfileTrust(join(root, 'connector-trust'))
  deps.db.prepare('INSERT INTO plugin_installations(plugin_id,state) VALUES(?,?)').run('linear-for-orbit', JSON.stringify({
    enabled: true, active: {
      source: { repositoryId: '101', ownerId: '202', pluginId: 'linear-for-orbit' },
      manifest: { grants: PROJECT_GRANTS }, digest: 'a'.repeat(64),
    },
    approval: { kind: 'signed' },
  }))
  const original = store.list()[0]!
  const approvalRevision = installation(deps.db, source)
  const { requestId, input: { provider, model } } = request
  await prepareReview(deps.db, owner, { source, approvalRevision, requestId, provider, model },
    async () => ({ kind: 'ok', value: reviewed }))
  const pluginDeps = { ...deps, pluginSource: source, pluginOwner: owner, pluginApprovalRevision: approvalRevision }
  const startRun = vi.spyOn(deps.supervisor, 'startRun')
  const sent = await startLinear(pluginDeps, reader, request, controller.signal)
  expect(sent).toMatchObject({ kind: 'ok', value: { kind: 'created' } })
  expect(startRun).toHaveBeenCalledTimes(1)

  const reachedWorkspace = deferred()
  const releaseWorkspace = deferred()
  const calls: string[] = []
  const rpc: codexServer.Rpc = async (method, params) => {
    if (method === 'config/read') return { config: { mcp_servers: { linear: {} } } }
    if (method === 'thread/start') return { thread: { id: 'receipt' } }
    if (method === 'mcpServerStatus/list') return { data: [{
      name: 'codex_apps', tools: { 'linear.get_workspace': {}, 'linear.get_user': {} },
    }] }
    const { tool } = params as { tool: string }
    calls.push(tool)
    if (tool === 'linear.get_workspace') {
      reachedWorkspace.resolve()
      await releaseWorkspace.promise
    }
    const id = tool === 'linear.get_workspace' ? scope.workspaceId : scope.userId
    return { content: [{ type: 'text', text: JSON.stringify({ id }) }] }
  }
  const close = vi.fn(async () => {})
  const appServer = vi.spyOn(codexServer, 'openAppServer').mockResolvedValue({ rpc, close, cwd: root })
  const pending = startLinear(pluginDeps, createReader(async () => '/codex'), request, controller.signal)
  try {
    await reachedWorkspace.promise
    const readSignal = appServer.mock.calls[0]![1]
    store.save({ ...original, approval: { kind: 'revoked' } })
    invalidatePluginReview(deps.db, source)
    invalidatePluginLaunches(deps.db, source)
    expect(readSignal.aborted).toBe(true)
    store.save(original)
    releaseWorkspace.resolve()
    expect(await pending).toMatchObject({ kind: 'denied' })
    expect(calls).toEqual(['linear.get_workspace'])
    expect(close).toHaveBeenCalledOnce()
    expect(startRun).toHaveBeenCalledTimes(1)
    expect(rows()).toHaveLength(1)
  } finally {
    releaseWorkspace.resolve()
    await pending
    appServer.mockRestore()
  }
})
