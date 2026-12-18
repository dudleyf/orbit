// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { linearReferences } from '../../../src/main/plugins/evidence'
import type { ReferenceAdapter } from '../../../src/main/plugins/homeReferences'
import { openDb } from '../../../src/main/store/db'
import type { PluginInstaller } from '../../../src/main/plugins/install'
import type { projectActivation } from '../../../src/main/plugins/projects'
import { registerPluginSurfaces } from '../../../src/main/plugins/surface'
import type { ProjectNotice } from '../../../src/shared/plugins/projects'
import type { OutsideRow } from '../../../src/shared/types'
import { deferred } from '../../deferred'
import { rendererFixture } from '../trustedRendererFixture'

const { requireApproval, openExternal, handlers, openPluginView } = vi.hoisted(() => ({
  requireApproval: vi.fn(), openExternal: vi.fn(), openPluginView: vi.fn(),
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
}))
vi.mock('../../../src/main/plugins/repositoryTrust', () => ({ requireApproval }))
vi.mock('../../../src/main/plugins/runtime', () => ({ openPluginView }))
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => ({}) }, shell: { openExternal },
  ipcMain: { handle: (name: string, handler: never) => handlers.set(name, handler) },
}))

const source = '1:2:documents'
const approvalRevision = 'a'.repeat(64) + ':1'
const doc = { id: 'intro', key: 'DOC-7', url: 'https://docs.example.org/intro', status: 'Awaiting review' }
const other = { id: 'guide', key: 'DOC-8', url: 'https://docs.example.org/guide', status: 'Published' }
const row = { cardKey: 'codex:work', id: 'work', kind: 'run', provider: 'codex', title: 'DOC-7 — Review changes',
  lastActivityAt: new Date().toISOString() } as OutsideRow
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function fixture(withReferences: ReferenceAdapter | boolean = true) {
  const db = openDb(':memory:')
  db.prepare('INSERT INTO plugin_installations VALUES (?,?)').run('documents', '{}')
  const renderer = rendererFixture()
  const second = rendererFixture()
  const rows = [row]
  const account = { workspaceId: randomUUID(), userId: randomUUID(), workspaceSlug: null }
  const read = vi.fn(async (): Promise<unknown> => [doc, other])
  const resolve = vi.fn(async (_scope: unknown, _id: string, _signal: AbortSignal) => doc)
  const verify = vi.fn(async () => {})
  const connector = () => ({ connect: async () => ({ ...account }), verify, read })
  const installer = { view: async () => ({ source: { repositoryId: '1', ownerId: '2', pluginId: 'documents' }, projects: true }) }
  const host = { db, rows: () => rows, binary: async () => null, connector,
    references: typeof withReferences === 'object' ? withReferences : withReferences ? { fromRead: (result: unknown) => result as typeof doc[], resolve } : undefined }
  requireApproval.mockReturnValue(approvalRevision)
  const revoke = registerPluginSurfaces(installer as unknown as PluginInstaller, () => !!rows.length, host)
  let channel: ReturnType<typeof projectActivation>
  let request: string
  const call = (method: string, input?: unknown) => channel.call(method, input)
  async function connect() {
    openPluginView.mockImplementationOnce((_window, _bundle, current) => {
      channel = current
      return { dispose: current.dispose, deliver: () => true, loaded: Promise.resolve(), alive: () => true }
    })
    request = randomUUID()
    await handlers.get('orbit:pluginSurface:open')!(renderer.event, request, source, {})
    return await call('connect') as { capabilities: string[]; sessions: { families: { root: string }[] } }
  }
  cleanup.push(() => { renderer.destroy(); second.destroy(); db.close() })
  const connected = await connect()
  const ref = connected.sessions.families[0]!.root
  const labels = (...labels: unknown[]) => call('labels', { labels })
  const label = { ref, text: doc.key, reference: { ...doc, collapseLeadingKey: true } }
  const notice = () => renderer.sent.at(-1)?.[1] as Extract<ProjectNotice, { kind: 'labels' }>
  const publish = async () => {
    await call('read', {})
    await labels(label)
    const chip = notice().labels[0]!
    return { source, approvalRevision, cardKey: chip.cardKey, token: chip.reference!.token }
  }
  const open = (input: unknown, owner = renderer) => handlers.get('orbit:pluginSurface:openReference')!(owner.event, input)
  const close = () => handlers.get('orbit:pluginSurface:close')!(renderer.event, request)
  return { capabilities: connected.capabilities, call, connect, close, read, resolve, account, label, labels, notice,
    publish, open, verify, rows, second, revoke: () => revoke(source) }
}

it('keeps plain labels inert and advertises references only with a host verifier', async () => {
  const f = await fixture(false)
  expect(f.capabilities).not.toContain('home.sessionReferences')
  await f.labels({ ref: f.label.ref, text: 'Draft' })
  expect(f.notice().labels).toMatchObject([{ cardKey: row.cardKey, text: 'Draft', expiresAt: expect.any(Number) }])
  expect(f.notice().labels[0]?.reference).toBeUndefined()
  await expect(f.labels(f.label)).rejects.toThrow()
})

it('binds the approved read to the card and window after returning Home, and opens only on request', async () => {
  const f = await fixture()
  expect(f.capabilities).toContain('home.sessionReferences')
  const handle = await f.publish()
  await f.close()
  expect(f.notice().labels[0]?.reference).toMatchObject({ ...doc, collapseLeadingKey: true })
  expect(f.resolve).not.toHaveBeenCalled()
  expect(openExternal).not.toHaveBeenCalled()
  await expect(f.open(handle, f.second)).rejects.toThrow()
  await expect(f.open({ ...handle, cardKey: 'different' })).rejects.toThrow()
  expect(f.resolve).not.toHaveBeenCalled()
  await f.open(handle)
  expect(f.resolve).toHaveBeenCalledWith(expect.objectContaining({ userId: f.account.userId }), doc.id, expect.any(AbortSignal))
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(doc.url)
  f.rows.length = 0
  await expect(f.open(handle)).rejects.toThrow()
  expect(f.resolve).toHaveBeenCalledOnce()
})

it.each([
  { url: other.url }, { status: other.status }, { key: other.key }, { url: 'file:///etc/passwd' },
  { url: 'https://unapproved.example.org/' }, { title: 'Replacement' },
])('rejects mixed or invented evidence %j', async change => {
  const f = await fixture()
  await f.call('read', {})
  await expect(f.labels({ ...f.label, reference: { ...f.label.reference, ...change } })).rejects.toThrow()
  expect(f.notice()?.kind).not.toBe('labels')
})

it('rejects an unobserved document, missing session, and arbitrary markup', async () => {
  const f = await fixture()
  await expect(f.labels(f.label)).rejects.toThrow()
  const g = await fixture()
  await g.call('read', {})
  g.rows.length = 0
  await expect(g.labels(g.label)).rejects.toThrow()
  const h = await fixture()
  await expect(h.labels({ ref: h.label.ref, text: '<a href="/">click</a>' })).rejects.toThrow()
})

it('retires handles when the account changes even for the same key, and expires fresh handles', async () => {
  const f = await fixture()
  const handle = await f.publish()
  f.account.userId = randomUUID()
  await f.connect()
  await expect(f.open(handle)).rejects.toThrow()
  const fresh = await f.publish()
  expect(fresh.token).not.toBe(handle.token)
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300_001)
  await expect(f.open(fresh)).rejects.toThrow()
  expect(f.resolve).not.toHaveBeenCalled()
})

it.each(['revoke', 'change status', 'remove session', 'change approval'])('rechecks before navigation after %s', async change => {
  const f = await fixture()
  const handle = await f.publish()
  const pending = deferred<typeof doc>()
  f.resolve.mockReturnValueOnce(pending.promise)
  const opening = f.open(handle)
  const assertion = expect(opening).rejects.toThrow()
  expect(f.resolve).toHaveBeenCalledOnce()
  if (change === 'revoke') {
    f.revoke()
    expect(f.resolve.mock.calls[0]![2].aborted).toBe(true)
  }
  if (change === 'remove session') f.rows.length = 0
  if (change === 'change approval') requireApproval.mockReturnValue('a'.repeat(64) + ':2')
  pending.resolve(change === 'change status' ? { ...doc, status: 'Published' } : doc)
  await assertion
  expect(openExternal).not.toHaveBeenCalled()
})

it('drops delayed evidence on revocation even when the connector completes successfully', async () => {
  const f = await fixture()
  const pending = deferred<unknown>()
  f.read.mockReturnValueOnce(pending.promise)
  const reading = f.call('read', {})
  f.revoke()
  pending.resolve([doc])
  await expect(reading).rejects.toThrow()
  await expect(f.labels(f.label)).rejects.toThrow()
  expect(openExternal).not.toHaveBeenCalled()
})

it('redeems a legacy issue-ID label only for its saved session and current Linear approval', async () => {
  const id = randomUUID()
  const issue = { id, key: 'ENG-10', url: 'https://linear.app/fixture/issue/ENG-10', title: 'Fixture', status: 'In Progress', projectId: null }
  const resolve = vi.fn(async () => ({ kind: 'ok' as const, value: [issue] }))
  const f = await fixture(linearReferences(resolve))
  Object.assign(f.account, { workspaceSlug: 'fixture' })
  await f.connect()
  f.read.mockResolvedValueOnce({ ...issue, id: issue.key, uuid: id, archivedAt: null })
  await f.call('read', {})
  const { ref } = f.label
  const entry = { primary: id, directProjectId: null, source: 'manual', order: 1, revision: 1, related: [] }
  await f.call('save', { revision: 0, book: { entries: { [ref]: entry } } })
  await f.labels({ ref, issueId: id })
  const published = f.notice().labels[0]!
  expect(published.reference).toMatchObject({ id, key: issue.key, status: issue.status, url: issue.url })
  const handle = { source, approvalRevision, cardKey: row.cardKey, token: published.reference!.token }
  await f.close()
  await f.open(handle)
  expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ userId: f.account.userId }), [id], expect.any(AbortSignal))
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(issue.url)
  requireApproval.mockReturnValue('a'.repeat(64) + ':3')
  await expect(f.open(handle)).rejects.toThrow()
  expect(resolve).toHaveBeenCalledOnce()
})

it('a label refresh cannot cancel an in-flight save of the pinned projects', async () => {
  const f = await fixture()
  const pending = deferred()
  f.verify.mockReturnValueOnce(pending.promise)
  const saving = f.call('save', { revision: 0, book: { entries: {} }, preferences: { pins: ['project'] } })
  await f.labels()
  pending.resolve()
  await expect(saving).resolves.toBe(1)
})

it('does not let an older label call overwrite a later publication', async () => {
  const f = await fixture()
  const pending = deferred()
  f.verify.mockReturnValueOnce(pending.promise)
  const old = f.labels({ ref: f.label.ref, text: 'Earlier' })
  await f.labels({ ref: f.label.ref, text: 'Current' })
  pending.resolve()
  await expect(old).rejects.toThrow()
  expect(f.notice().labels[0]?.text).toBe('Current')
})

it('does not accept a late reply from a prior activation after a new connect', async () => {
  const f = await fixture()
  const pending = deferred<unknown>()
  f.read.mockReturnValueOnce(pending.promise)
  const reading = f.call('read', {})
  await f.connect()
  pending.resolve([doc])
  await expect(reading).rejects.toThrow()
  await expect(f.labels(f.label)).rejects.toThrow()
})

it('forgets a formerly verified issue if the latest approved read has no destination', async () => {
  const f = await fixture(linearReferences(vi.fn()))
  Object.assign(f.account, { workspaceSlug: 'fixture' })
  await f.connect()
  const issue = { uuid: randomUUID(), id: 'ENG-10', archivedAt: null, title: 'Fixture', projectId: null }
  const url = 'https://linear.app/fixture/issue/ENG-10'
  f.read.mockResolvedValueOnce({ ...issue, url }).mockResolvedValueOnce(issue)
  await f.call('read', {})
  await f.call('read', {})
  const label = { ref: f.label.ref, text: issue.id, reference: { id: issue.uuid, key: issue.id, url } }
  await expect(f.labels(label)).rejects.toThrow()
})

it('accepts the v1 label shape without a provider ID and only displays the observed key and status', async () => {
  const f = await fixture()
  await f.call('read', {})
  const reference = { key: doc.key, url: doc.url, collapseLeadingKey: true }
  await f.call('labels', { format: 'session', labels: [{ ref: f.label.ref, text: 'Document', reference }] })
  expect(f.notice().labels[0]).toMatchObject({ text: doc.key, reference: { ...reference, status: doc.status } })
  const token = f.notice().labels[0]!.reference!.token
  await f.call('labels', { format: 'session', labels: [] })
  expect(f.notice().labels).toEqual([])
  await expect(f.open({ source, approvalRevision, cardKey: row.cardKey, token })).rejects.toThrow()
  expect(f.resolve).not.toHaveBeenCalled()
})
