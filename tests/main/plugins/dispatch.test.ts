// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferred } from '../../deferred'
import { PROJECT_GRANTS } from '../../../src/shared/plugins/manifest'
import { openDb } from '../../../src/main/store/db'
import { PluginStore } from '../../../src/main/store/plugins'
import { releaseFixture, sampleFiles, TAG_URL, zipFiles } from './releaseFixture'

type Handler = (event: unknown, ...args: unknown[]) => unknown
const invokes = new Map<string, Handler>()
const sends = new Map<string, Handler>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, handle: Handler) => invokes.set(name, handle),
    on: (name: string, handle: Handler) => sends.set(name, handle),
  },
}))

vi.mock('../../../src/main/plugins/profileTrust', () => ({ verifyProfileTrust: vi.fn() }))

const { trustedHandle, trustedOn, sendToTrustedRenderers } = await import('../../../src/main/trustedIpc')
const { rendererFixture } = await import('../trustedRendererFixture')
const fixtures: ReturnType<typeof rendererFixture>[] = []
function renderer(options?: Parameters<typeof rendererFixture>[0]) {
  const fixture = rendererFixture(options)
  fixtures.push(fixture)
  return fixture
}
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.destroy()
  invokes.clear()
  sends.clear()
})

describe('private Orbit IPC', () => {
  it('recognizes the registered main document for invoke, send and broadcasts', () => {
    const trusted = renderer()
    const guest = renderer({ trusted: false })
    const foreignPage = renderer({ url: 'https://example.test/' })
    const subframe = { ...trusted.event, senderFrame: { ...trusted.event.senderFrame } }
    const read = vi.fn(() => 'synthetic reply')
    const write = vi.fn()
    trustedHandle('fixture:read', read)
    trustedOn('fixture:write', write)
    const invoke = invokes.get('fixture:read')!
    const send = sends.get('fixture:write')!
    for (const denied of [guest.event, foreignPage.event, subframe, { ...trusted.event, senderFrame: null }]) {
      expect(() => invoke(denied)).toThrow('Untrusted Orbit renderer')
      send(denied, 'synthetic input')
    }
    expect(invoke(trusted.event)).toBe('synthetic reply')
    send(trusted.event, 'synthetic input')
    expect(read).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledExactlyOnceWith(trusted.event, 'synthetic input')
    sendToTrustedRenderers('fixture:event', 'synthetic update')
    expect(trusted.sent).toEqual([['fixture:event', 'synthetic update']])
    expect(guest.sent).toEqual([])
    expect(foreignPage.sent).toEqual([])
  })

  it('rejects dispatch and delivery across same-URL reloads and accepts a reopened renderer', async () => {
    const original = renderer()
    const launch = deferred<void>()
    const response = deferred<string>()
    const pendingHandler = vi.fn()
    trustedHandle('fixture:wait', pendingHandler, launch.promise)
    trustedHandle('fixture:reply', () => response.promise)
    const pendingDispatch = invokes.get('fixture:wait')!(original.event) as Promise<unknown>
    const pendingReply = invokes.get('fixture:reply')!(original.event) as Promise<unknown>
    const dispatchError = expect(pendingDispatch).rejects.toThrow('Untrusted Orbit renderer')
    const replyError = expect(pendingReply).rejects.toThrow('Orbit renderer changed')
    original.navigate()
    sendToTrustedRenderers('fixture:event')
    expect(original.sent).toEqual([])
    original.commit()
    launch.resolve()
    response.resolve('synthetic reply')
    await dispatchError
    await replyError
    expect(pendingHandler).not.toHaveBeenCalled()
    original.destroy()
    const reopened = renderer()
    await invokes.get('fixture:wait')!(reopened.event)
    expect(pendingHandler).toHaveBeenCalledTimes(1)
  })
})

it('denies a plugin guest and expires a Settings review in another window across revoke and reapproval', async () => {
  const { GitHubPlugins } = await import('../../../src/main/plugins/github')
  const { PluginInstaller } = await import('../../../src/main/plugins/install')
  const { registerPluginIpc } = await import('../../../src/main/plugins/ipc')
  const root = mkdtempSync(join(tmpdir(), 'orbit-plugin-dispatch-'))
  vi.stubEnv('ORBIT_HOME', root)
  const db = openDb(join(root, 'orbit.db'))
  try {
    const release = releaseFixture()
    const id = 'session-shortcut'
    release.put('1.0.0', zipFiles(sampleFiles('1.0.0', { orbitApi: '^1.1.0', grants: PROJECT_GRANTS })))
    const change = (source: unknown) => sendToTrustedRenderers('fixture:changed', source)
    registerPluginIpc(new PluginInstaller(new PluginStore(db, join(root, 'plugins')), new GitHubPlugins(release.request), change))
    const first = renderer()
    const old = renderer()
    const guest = renderer({ trusted: false })
    const inspect = invokes.get('orbit:plugins:inspect')!
    const confirm = invokes.get('orbit:plugins:confirm')!
    const review = invokes.get('orbit:plugins:reviewInstalled')!
    const revoke = invokes.get('orbit:plugins:revokeTrust')!
    expect(() => inspect(guest.event, TAG_URL + 'v1.0.0')).toThrow('Untrusted Orbit renderer')
    const installed = await inspect(first.event, TAG_URL + 'v1.0.0') as { token: string }
    expect(() => confirm(guest.event, installed.token, 'signed')).toThrow('Untrusted Orbit renderer')
    await confirm(first.event, installed.token, 'signed')
    const stale = await review(old.event, id) as { token: string }
    expect(() => revoke(guest.event, id)).toThrow('Untrusted Orbit renderer')
    await revoke(first.event, id)
    const approved = await review(first.event, id) as { token: string }
    await confirm(first.event, approved.token, 'signed')
    await expect(confirm(old.event, stale.token, 'signed')).rejects.toThrow('The installation changed')
    expect(first.sent).toHaveLength(3)
    expect(old.sent).toEqual(first.sent)
    expect(guest.sent).toEqual([])
  } finally {
    db.close()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})
