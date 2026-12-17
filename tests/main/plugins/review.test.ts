// @vitest-environment node
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { contextReference } from '../../../src/main/linear/context'
import { projectPreview } from '../../../src/main/linear/projectContext'
import { startProject } from '../../../src/main/linear/start'
import type { LinearReader } from '../../../src/main/linear/reader'
import { installation, invalidatePluginReview, prepareReview, verifySend } from '../../../src/main/plugins/review'
import { allPages } from '../../../src/main/providers/codex/pages'
import { openDb } from '../../../src/main/store/db'
import { PluginStore } from '../../../src/main/store/plugins'
import { deferred } from '../../deferred'
import type { SessionsDeps } from '../../../src/main/sessions'
import type { ProjectLaunch } from '../../../src/shared/linear'
import { DEFAULT_MODEL } from '../../../src/shared/models'
import { PROJECT_GRANTS } from '../../../src/shared/plugins/manifest'

vi.mock('../../../src/main/plugins/profileTrust', () => ({ verifyProfileTrust: vi.fn() }))
vi.mock('../../../src/main/store/linearSessions', () => ({ findLaunch: () => null }))
const owner = {}
const source = '1:2:linear'
const target = { workspaceId: randomUUID(), userId: randomUUID(), projectId: randomUUID() }
const project = { id: target.projectId, key: 'P-1', name: 'Test' }
const detail = { project, status: 'Active', description: 'Brief', milestones: [], issues: [], url: 'https://linear.app/test/project/example' }
const ref = projectPreview(target, detail)
const draft = { source, approvalRevision: 'a'.repeat(64) + ':0', requestId: randomUUID(), provider: 'codex' as const, model: DEFAULT_MODEL.codex.model }
const request: ProjectLaunch = {
  requestId: draft.requestId, review: ref.review, acceptMissing: false,
  input: { provider: draft.provider, model: draft.model, text: 'Keep these instructions', folder: '/tmp', fast: false, effort: null, permissionProfile: 'auto' },
}
let db: DatabaseSync
const verify = () => verifySend(db, owner, source, request)
const pages = (fail = false) => allPages('Linear issues', async cursor => {
  if (cursor && fail) throw new Error('Failed final page')
  return { data: [cursor ? 2 : 1], nextCursor: cursor ? null : 'next' }
})

beforeEach(async () => {
  vi.stubEnv('ORBIT_HOME', '/tmp/unused-' + randomUUID())
  db = openDb(':memory:')
  db.prepare('INSERT INTO plugin_installations VALUES (?,?)').run('linear', JSON.stringify({
    enabled: true, active: { source: { repositoryId: '1', ownerId: '2', pluginId: 'linear' }, manifest: { grants: PROJECT_GRANTS }, digest: 'a'.repeat(64) },
  }))
  expect(await prepareReview(db, owner, draft, async () => {
    await pages()
    return { kind: 'ok', value: ref }
  })).toEqual({ kind: 'ok', value: ref })
})
afterEach(() => { db.close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

it('rejects an unchanged project preview on a failed final page and preserves instructions', async () => {
  const startRun = vi.fn()
  const deps = { db, pluginSource: source, pluginOwner: owner, supervisor: { startRun } } as unknown as SessionsDeps
  const reader = { projectDetail: async () => { await pages(true); return detail } } as unknown as LinearReader
  expect(await startProject(deps, reader, request, new AbortController().signal)).toMatchObject({ kind: 'transient', message: 'Failed final page' })
  expect(startRun).not.toHaveBeenCalled()
  expect(request.input.text).toBe('Keep these instructions')
  expect(verify).toThrow(/review/)
})

it('requires another review for a changed page chain or changed bytes even with matching section hashes', async () => {
  expect((await verify().replay(async () => ref)).changed).toBe(true)
  expect((await verify().replay(async () => ({ ...ref, body: ref.body + '!' }))).changed).toBe(true)
})

it('rechecks account identity after the final page and starts nothing if it changed', async () => {
  const startRun = vi.fn()
  const deps = { db, pluginSource: source, pluginOwner: owner, supervisor: { startRun } } as unknown as SessionsDeps
  const reader = {
    projectDetail: async () => { await pages(); return detail },
    verify: async () => ({ scope: { ...target, userId: randomUUID() } }),
  } as unknown as LinearReader
  expect(await startProject(deps, reader, request, new AbortController().signal)).toMatchObject({ kind: 'denied' })
  expect(startRun).not.toHaveBeenCalled()
})

it('rejects a different window, draft, account, target, section hashes or recipient', () => {
  expect(() => verifySend(db, {}, source, request)).toThrow(/review/)
  for (const change of [
    { requestId: randomUUID() }, { input: { ...request.input, model: 'different' } },
    { review: { ...ref.review, hashes: {} } },
    ...['userId', 'workspaceId', 'projectId'].map(key => ({ review: { ...ref.review, target: { ...ref.review.target, [key]: randomUUID() } } })),
  ]) expect(() => verifySend(db, owner, source, { ...request, ...change })).toThrow(/review/)
})

it('rechecks consent and five-minute expiry even after successful replay', async () => {
  const proof = verify()
  expect((await proof.replay(async () => { await pages(); return ref })).changed).toBe(false)
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300_000)
  expect(() => proof.commit()).toThrow(/expired/)
  db.exec("UPDATE plugin_installations SET state=json_set(state,'$.active.manifest.grants',json('[]'))")
  expect(() => proof.commit()).toThrow(/access/)
})

it('requires explicit acceptance of reviewed omissions and consumes the review once', async () => {
  const partial = projectPreview(target, { ...detail, milestones: null })
  await prepareReview(db, owner, draft, async () => ({ kind: 'ok', value: partial }))
  const confirm = async (acceptMissing: boolean) => {
    const proof = verifySend(db, owner, source, { ...request, review: partial.review, acceptMissing })
    await proof.replay(async () => partial)
    return proof.commit
  }
  expect(await confirm(false)).toThrow(/review/)
  expect(await confirm(true)).not.toThrow()
  expect(verify).toThrow(/review/)
})

it('counts the entire UTF-8 reference including wrapping and multibyte characters', () => {
  const base = '😀'
  const text = base + 'x'.repeat(131072 - Buffer.byteLength(contextReference({ text: base }).body))
  expect(Buffer.byteLength(contextReference({ text }).body)).toBe(131072)
  expect(() => contextReference({ text: text + 'x' })).toThrow(/too large/)
})

it('rejects a delayed preview and consumes a reviewed Send when approval is revoked and restored', async () => {
  const proof = verify()
  await proof.replay(async () => { await pages(); return ref })
  const store = new PluginStore(db, '/tmp/unused-orbit-review')
  const original = store.list()[0]!
  store.save({ ...original, approval: { kind: 'revoked' } })
  invalidatePluginReview(db, source)
  expect(proof.signal.aborted).toBe(true)
  store.save({ ...original, approval: { kind: 'signed' } })
  expect(() => proof.commit()).toThrow(/access|review/)
  const read = deferred<{ kind: 'ok'; value: typeof ref }>()
  const load = vi.fn((_signal: AbortSignal) => read.promise)
  const oldDraft = { ...draft, approvalRevision: installation(db, source) }
  const pending = prepareReview(db, owner, oldDraft, load)
  store.save({ ...original, approval: { kind: 'revoked' } })
  invalidatePluginReview(db, source)
  expect(load.mock.calls[0]![0].aborted).toBe(true)
  store.save({ ...original, approval: { kind: 'signed' } })
  read.resolve({ kind: 'ok', value: ref })
  expect(await pending).toMatchObject({ kind: 'denied' })
  load.mockClear()
  expect(await prepareReview(db, owner, oldDraft, load)).toMatchObject({ kind: 'denied' })
  expect(load).not.toHaveBeenCalled()
})

it('retains approval while disabled and expires the old review on re-enable', async () => {
  const proof = verify()
  await proof.replay(async () => { await pages(); return ref })
  const store = new PluginStore(db, '/tmp/unused-orbit-review')
  const original = { ...store.list()[0]!, approval: { kind: 'signed' as const } }
  store.save({ ...original, enabled: false })
  expect(() => installation(db, source)).toThrow(/access/)
  store.save({ ...original, enabled: true })
  expect(store.list()[0]!.approval).toEqual({ kind: 'signed' })
  expect(installation(db, source)).not.toBe(draft.approvalRevision)
  expect(() => proof.commit()).toThrow(/access|review/)
})
