// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { mobileMenu } from '../../../src/main/mobile/menu'
import { deferred } from '../../deferred'
import { pilot } from './host'

const { show, encryption, decrypt } = vi.hoisted(() => ({ show: vi.fn(), encryption: vi.fn(), decrypt: vi.fn() }))
vi.mock('electron', () => ({
  app: { getAppPath: () => process.env.ORBIT_HOME },
  dialog: { showMessageBox: show },
  safeStorage: { isAsyncEncryptionAvailable: encryption, decryptStringAsync: decrypt },
}))

it('shares native consent and cancellation across Settings and the menu and ignores stale actions', async () => {
  const h = await pilot()
  onTestFinished(h.dispose)
  const deps = { ...h.deps, claude: { currentRequest: () => undefined } }
  const changed = vi.fn()
  const bin = join(h.root, 'resources', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'orbit-mobile'), '')
  expect(mobileMenu(deps, changed)).toBeUndefined()
  writeFileSync(join(bin, 'orbit-pairing'), '')
  const mobile = mobileMenu(deps, changed)!
  const consent = deferred<{ response: number }>()
  const vault = deferred<boolean>()
  encryption.mockReturnValue(vault.promise)
  show.mockReturnValueOnce(consent.promise)
  const first = mobile.act('pair', 0)
  await mobile.act('pair', 0)
  expect(show).toHaveBeenCalledTimes(1)
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ buttons: ['Show QR code', 'Cancel'], defaultId: 1 }))
  consent.resolve({ response: 1 })
  await first
  expect(encryption).not.toHaveBeenCalled()
  show.mockResolvedValue({ response: 0 })
  await mobile.act('pair', 0)
  expect(mobile.status()).toEqual({ state: 'pairing', revision: 1 })
  await mobile.act('cancel', 0)
  expect(mobile.status().state).toBe('pairing')
  const menu = mobile.item().submenu
  if (!Array.isArray(menu)) throw new Error('Expected mobile submenu')
  const cancel = menu.find(item => item.label === 'Cancel connection')!
  expect(cancel.click).toBeDefined()
  Reflect.apply(cancel.click!, cancel, [])
  expect(mobile.status()).toEqual({ state: 'off', revision: 1 })
  vault.resolve(true)
  expect(changed).toHaveBeenCalledTimes(2)

  // A saved phone remains revocable when the connection drops during consent.
  h.deps.db.exec("INSERT INTO mobile_grant(id, sealed) VALUES (1, X'01')")
  const restore = deferred<never>()
  decrypt.mockReturnValue(restore.promise)
  const saved = mobileMenu(deps, changed)!
  saved.stop()
  const offline = saved.status()
  expect(offline.state).toBe('offline')
  await saved.act('reconnect', offline.revision)
  expect(saved.status().state).toBe('restoring')
  await saved.act('cancel', saved.status().revision)
  expect(saved.status().state).toBe('offline')
  await saved.act('revoke', offline.revision)
  expect(saved.status().state).toBe('offline')
  const revoke = deferred<{ response: number }>()
  show.mockReturnValueOnce(revoke.promise)
  const confirmed = saved.act('revoke', saved.status().revision)
  saved.stop()
  revoke.resolve({ response: 0 })
  await confirmed
  expect(saved.status().state).toBe('off')
  restore.reject(new Error('Cancelled'))
})
