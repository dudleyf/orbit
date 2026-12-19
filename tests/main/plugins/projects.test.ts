// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { projectActivation } from '../../../src/main/plugins/projects'
import { restoreApproval, sealApproval } from '../../../src/main/plugins/repositoryTrust'
import { PROJECT_GRANTS } from '../../../src/shared/plugins/manifest'
import { openDb } from '../../../src/main/store/db'
import { PluginStore, type PluginInstallation } from '../../../src/main/store/plugins'
import { deferred } from '../../deferred'

vi.mock('electron', () => ({
  app: { whenReady: async () => {} },
  safeStorage: {
    isAsyncEncryptionAvailable: () => true,
    encryptStringAsync: async (text: string) => Buffer.from(text),
    decryptStringAsync: async (bytes: Buffer) => ({ result: bytes.toString() }),
  },
  shell: {},
}))

const id = 'linear'
const source = '1:2:linear'
const active = {
  source: { repositoryId: '1', ownerId: '2', pluginId: id },
  manifest: { grants: PROJECT_GRANTS }, digest: 'a'.repeat(64),
} as PluginInstallation['active']
const identity = { workspaceId: randomUUID(), userId: randomUUID(), workspaceSlug: 'fixture' }
let db: DatabaseSync
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orbit-project-trust-'))
  vi.stubEnv('ORBIT_HOME', root)
  db = openDb(join(root, 'orbit.db'))
})
afterEach(() => {
  db.close()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('requires a matching local approval before creating a connector', async () => {
  const connector = vi.fn(() => ({ connect: async () => identity, verify: async () => {}, read: async () => [] }))
  const host = { db, rows: () => [], binary: async () => null, connector }
  const open = (key = source) => projectActivation(host, key, null, vi.fn(), new Map())
  const row: PluginInstallation = {
    active, previous: null, enabled: true, working: true, approval: { kind: 'local', seal: await sealApproval(active) },
  }
  db.prepare('INSERT INTO plugin_installations VALUES (?,?)').run(id, JSON.stringify(row))
  expect(() => open()).toThrow()
  expect(connector).not.toHaveBeenCalled()
  await restoreApproval(db, row)
  expect(() => open('10:2:linear')).toThrow()
  const activation = open()
  expect(connector).toHaveBeenCalledTimes(1)
  activation.dispose()
})

it('rejects a pending read and subsequent calls after revoke and reapproval', async () => {
  const pending = deferred()
  const read = vi.fn(() => pending.promise)
  const connector = () => ({ connect: async () => identity, verify: async () => {}, read })
  const row: PluginInstallation = { active, previous: null, enabled: true, working: true,
    approval: { kind: 'local', seal: await sealApproval(active) } }
  const store = new PluginStore(db, join(root, 'plugins'))
  store.save(row)
  await restoreApproval(db, row)
  const activation = projectActivation({ db, rows: () => [], binary: async () => null, connector }, source, null, vi.fn(), new Map())
  await activation.call('connect', undefined)
  const result = activation.call('read', {})
  const denied = expect(result).rejects.toThrow(/^denied$/)
  expect(read).toHaveBeenCalledTimes(1)
  store.save({ ...row, approval: { kind: 'revoked' } })
  store.save(row)
  pending.resolve()
  await denied
  await expect(activation.call('read', {})).rejects.toThrow(/^denied$/)
  expect(read).toHaveBeenCalledTimes(1)
})
