// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { PluginInstaller } from '../../../src/main/plugins/install'
import { conversationReturn, registerPluginSurfaces, RETURN_LIFETIME_MS } from '../../../src/main/plugins/surface'
import type { IssueMatch, Read, Scope } from '../../../src/shared/linear'
import { deferred } from '../../deferred'
import { rendererFixture } from '../trustedRendererFixture'

const { requireApproval, openExternal, handlers, openPluginView } = vi.hoisted(() => ({
  requireApproval: vi.fn(),
  openPluginView: vi.fn(),
  openExternal: vi.fn(),
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
}))
vi.mock('../../../src/main/plugins/repositoryTrust', () => ({ requireApproval }))
vi.mock('../../../src/main/plugins/runtime', () => ({ openPluginView }))
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => ({}) }, session: {}, WebContentsView: class {},
  shell: { openExternal },
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(name, handler) },
}))

describe('the trusted return to a conversation', () => {
  it('maps an opaque token to the selected session exactly once', () => {
    const session = { type: 'run', id: 'selected-fixture' } as const
    const exists = vi.fn(() => true)
    const back = conversationReturn(session, exists)
    expect(back.token).not.toContain(session.id)
    expect(back.take()).toEqual(session)
    expect(back.take()).toBeNull()
    expect(exists).toHaveBeenCalledExactlyOnceWith(session)
  })

  it('expires after five minutes and cannot be redeemed if the session disappears', () => {
    const session = { type: 'outside', id: 'removed-fixture' } as const
    let now = 10
    const expired = conversationReturn(session, () => true, () => now)
    now += RETURN_LIFETIME_MS
    expect(expired.take()).toBeNull()
    const removed = conversationReturn(session, () => false)
    expect(removed.take()).toBeNull()
    expect(removed.take()).toBeNull()
  })
})

it('blocks stale Home references in both windows before provider access and checks pending opens before delivery', async () => {
  const left = rendererFixture()
  const right = rendererFixture()
  const guest = rendererFixture({ trusted: false })
  const oldRevision = 'a'.repeat(64) + ':1'
  const newRevision = 'a'.repeat(64) + ':3'
  const scope = { workspaceId: randomUUID(), userId: randomUUID() }
  const issue = { id: randomUUID(), key: 'ENG-1', url: 'https://linear.app/fixture/issue/eng-1', title: 'Fixture', projectId: null }
  const ref = { source: '1:2:linear', approvalRevision: oldRevision, scope, ...issue }
  const result = deferred<Read<IssueMatch[]>>()
  const resolve = vi.fn((_scope: Scope, _ids: string[], _signal?: AbortSignal) => result.promise)
  const invalidateReferences = registerPluginSurfaces({} as PluginInstaller, () => false, {
    db: {} as never, rows: () => [], binary: async () => null, resolve,
  })
  const open = handlers.get('orbit:pluginSurface:openReference')!
  try {
    requireApproval.mockReturnValue(oldRevision)
    expect(() => open(guest.event, ref)).toThrow('Untrusted Orbit renderer')
    const pending = open(left.event, ref)
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [issue.id], expect.any(AbortSignal))
    requireApproval.mockImplementationOnce(() => { throw new Error('denied') })
    invalidateReferences(ref.source)
    expect(resolve.mock.calls[0]![2]!.aborted).toBe(true)
    await expect(open(right.event, ref)).rejects.toThrow('denied')
    requireApproval.mockReturnValue(newRevision)
    result.resolve({ kind: 'ok', value: [issue as IssueMatch] })
    await expect(pending).rejects.toThrow('denied')
    await expect(open(left.event, ref)).rejects.toThrow('denied')
    await expect(open(right.event, ref)).rejects.toThrow('denied')
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(openExternal).not.toHaveBeenCalled()
    await expect(open(right.event, { ...ref, approvalRevision: newRevision })).resolves.toBeUndefined()
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(issue.url)
  } finally {
    left.destroy()
    right.destroy()
    guest.destroy()
  }
})

it('leaves the guest and its entry visible if the connector denies access before the page finishes loading', async () => {
  const renderer = rendererFixture()
  const loaded = deferred()
  const channelOpened = deferred<ReturnType<typeof import('../../../src/main/plugins/projects').projectActivation>>()
  const dispose = vi.fn()
  const source = { repositoryId: '1', ownerId: '2', pluginId: 'linear' }
  const resolve = vi.fn()
  const connector = vi.fn(() => ({
    connect: async () => { throw new Error('unavailable') },
    verify: vi.fn(), read: vi.fn(),
  }))
  const code = Uint8Array.of(1)
  const installer = { view: async () => ({ source, projects: true, code }) }
  const revision = 'a'.repeat(64) + ':1'
  requireApproval.mockReturnValue(revision)
  openPluginView.mockImplementationOnce((_window, _bundle, channel) => {
    channelOpened.resolve(channel)
    return { dispose, deliver: () => true, loaded: loaded.promise, alive: () => !dispose.mock.calls.length }
  })
  registerPluginSurfaces(installer as unknown as PluginInstaller, () => false, {
    db: {} as never, rows: () => [], binary: async () => null, connector, resolve,
  })
  const open = handlers.get('orbit:pluginSurface:open')!
  try {
    const result = open(renderer.event, randomUUID(), '1:2:linear', {})
    const channel = await channelOpened.promise
    await expect(channel.call('connect', undefined)).rejects.toThrow(/^denied$/)
    await expect(channel.call('read', {})).rejects.toThrow(/^denied$/)
    expect(connector.mock.results[0]!.value.read).not.toHaveBeenCalled()
    loaded.resolve()
    await expect(result).resolves.toEqual({ returnAvailable: false })
    expect(dispose).not.toHaveBeenCalled()
    expect(renderer.sent).toEqual([['orbit:projects', { kind: 'revoked', source: '1:2:linear', approvalRevision: revision }]])
  } finally {
    renderer.destroy()
  }
})
