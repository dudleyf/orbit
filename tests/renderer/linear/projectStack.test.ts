import { describe, expect, it, vi } from 'vitest'
import { readStack, visibleProjects, writeStack } from '../../../src/renderer/linear/projectStack'
import { createFixtureBridge } from '../../../src/renderer/fixtures/orbit.fixture'
import type { Catalog } from '../../../src/shared/linear'
import { deferred } from '../../deferred'

const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const scope = { workspaceId: uuid(1), userId: uuid(2) }
const a = { id: uuid(3), key: 'P-1', name: 'A', mine: true }
const b = { id: uuid(4), key: 'P-2', name: 'B', mine: false }
const catalog = (): Catalog => ({ scope, projects: [a, b] })
const base = 'linear.' + scope.workspaceId + '.' + scope.userId
const bridgeFor = () => createFixtureBridge({ linear: { catalog: catalog(), issues: [], details: [] } })

describe('Project stack preferences', () => {
  it('migrates once, including the last unpin', async () => {
    const bridge = bridgeFor()
    await bridge.settings.set(base + '.project', a.id)
    await bridge.settings.set(base + '.' + a.id + '.view', JSON.stringify({ all: true }))
    await bridge.settings.set(base + '.mine', 'true')
    await bridge.settings.set(base + '.working', 'true')
    const allocate = vi.spyOn(bridge.settings, 'set')
    expect(await Promise.all([readStack(bridge.settings, catalog()), readStack(bridge.settings, catalog())])).toEqual([
      { pins: [a.id], all: true, includeActive: true },
      { pins: [a.id], all: true, includeActive: true },
    ])
    expect(allocate).toHaveBeenCalledOnce()
    expect(await bridge.settings.get(base + '.stack')).toEqual(JSON.stringify({ pins: [a.id], includeActive: true, all: true }))
    await bridge.settings.set(base + '.stack', JSON.stringify({ pins: [], all: true, includeActive: false }))
    expect(await readStack(bridge.settings, catalog())).toEqual({ pins: [], all: true, includeActive: false })
    expect(await bridge.settings.get(base + '.mine')).toBe('true')
    expect(await bridge.settings.get(base + '.working')).toBe('true')
  })

  it('filters invalid, duplicate and inaccessible pins while preserving their order', async () => {
    const { settings } = bridgeFor()
    await settings.set(base + '.stack', JSON.stringify({ pins: [b.id, b.id, 'bogus', uuid(30), a.id], includeActive: 'false' }))
    expect(await readStack(settings, catalog())).toEqual({ pins: [b.id, a.id], includeActive: true, all: false })
    expect(await readStack(settings, { scope: { ...scope, userId: uuid(10) }, projects: [a, b] })).toEqual({
      pins: [], includeActive: true, all: false,
    })
  })

  it('leaves a stored value alone when the read fails or its contents are malformed', async () => {
    const { settings } = bridgeFor()
    await settings.set(base + '.project', a.id)
    await settings.set(base + '.stack', 'broken json')
    vi.spyOn(settings, 'get').mockRejectedValueOnce(new Error('settings unavailable'))
    await expect(readStack(settings, catalog())).rejects.toThrow('settings unavailable')
    expect(await settings.get(base + '.stack')).toBe('broken json')
    expect(await readStack(settings, catalog())).toEqual({ pins: [], includeActive: true, all: false })
    expect(await settings.get(base + '.stack')).toBe('broken json')
  })

  it('writes picks in order when a previous write is still pending', async () => {
    const { settings } = bridgeFor()
    const started = deferred()
    const firstSave = deferred()
    const save = settings.set.bind(settings)
    vi.spyOn(settings, 'set').mockImplementationOnce(async (key, value) => {
      started.resolve()
      await firstSave.promise
      await save(key, value)
    })
    const pin = writeStack(settings, catalog(), { pins: [a.id], includeActive: true, all: true })
    await started.promise
    const unpin = writeStack(settings, catalog(), { pins: [], includeActive: false, all: true })
    firstSave.resolve()
    await Promise.all([pin, unpin])
    expect(await readStack(settings, catalog())).toEqual({ pins: [], includeActive: false, all: true })
  })
})

describe('visible projects', () => {
  it('keeps pins first and includes active projects once in name and UUID order', () => {
    const c = { ...a, id: uuid(5) }
    const d = { ...b, id: uuid(6), name: 'D' }
    const prefs = { pins: [b.id], includeActive: true, all: false }
    expect(visibleProjects([a, b], prefs, new Set([a.id, b.id]))).toEqual([b, a])
    expect(visibleProjects([c, b, a, d], prefs, new Set([a.id, b.id, c.id]))).toEqual([b, a, c])
    expect(visibleProjects([c, b, a, d], { ...prefs, includeActive: false }, new Set([a.id, b.id, c.id]))).toEqual([b])
  })
})
