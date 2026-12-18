// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import type { PluginApi } from '../../../src/shared/plugins/manifest'

const { expose, invoke } = vi.hoisted(() => ({ expose: vi.fn(), invoke: vi.fn() }))
vi.mock('electron', () => ({
  contextBridge: { executeInMainWorld: vi.fn(), exposeInMainWorld: expose },
  ipcRenderer: { on: vi.fn(), invoke },
}))
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

async function preload(granted: boolean): Promise<PluginApi> {
  vi.resetModules()
  vi.stubGlobal('process', { ...process, isMainFrame: true, argv: granted ? ['--orbit-projects-guest'] : [] })
  vi.stubGlobal('window', { addEventListener: vi.fn() })
  await import('../../../src/preload/plugin')
  return expose.mock.calls[0]![1]
}

it('leaves the unprivileged view API alone', async () => {
  expect(Object.keys(await preload(false))).toEqual(['views'])
})

it('only sends label data through the approved channel, including an explicit empty set', async () => {
  const api = await preload(true)
  expect(api.extensions).toBeDefined()
  const labels = [{ ref: 'session', text: 'Draft' }]
  await api.extensions!.setLabels(labels)
  await api.extensions!.setLabels([])
  expect(invoke.mock.calls).toEqual([
    ['orbit-plugin:projects', 'labels', { format: 'session', labels }],
    ['orbit-plugin:projects', 'labels', { format: 'session', labels: [] }],
  ])
})
