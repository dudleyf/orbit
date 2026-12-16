import { act, renderHook } from '@testing-library/react'
import { StrictMode, useEffect } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { projectPagesAccountChanged, useProjectPages } from '../../../src/renderer/linear/useProjectPages'
import { createFixtureBridge } from '../../../src/renderer/fixtures/orbit.fixture'
import type { Catalog, Issue, Read, Scope } from '../../../src/shared/linear'
import { deferred } from '../../deferred'

const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const scope = { workspaceId: uuid(1), userId: uuid(2) }
const a = { id: uuid(3), key: 'P-1', name: 'A', mine: true }
const b = { id: uuid(4), key: 'P-2', name: 'B', mine: false }
const catalog = (identity: Scope = scope): Catalog => ({ scope: identity, projects: [a, b] })
const issue = (project: typeof a, n: number): Issue => ({
  id: uuid(n), projectId: project.id, title: 'Only in ' + project.name, key: 'ENG-' + n,
  url: 'https://linear.app/example/issue/ENG-' + n, parent: null, status: 'Todo', statusType: 'unstarted',
})
const rowA = issue(a, 10)
const rowB = issue(b, 20)
const bridgeFor = (issues: Issue[] = [rowA, rowB]) => createFixtureBridge({ linear: { catalog: catalog(), issues, details: [] } })

describe('Project pages', () => {
  it('B loads while A is pending', async () => {
    const bridge = bridgeFor()
    const pendingA = deferred<Read<Issue[]>>()
    const pendingB = deferred<Read<Issue[]>>()
    const issues = vi.spyOn(bridge.linear, 'issues').mockReturnValueOnce(pendingA.promise).mockReturnValueOnce(pendingB.promise)
    const verified = catalog()
    const accessLost = vi.fn()
    const { result } = renderHook(() => {
      const state = useProjectPages(bridge, verified, true, accessLost)
      useEffect(() => state.setIncluded([a.id, b.id, b.id, uuid(40)]), [state.setIncluded])
      return state
    }, { wrapper: StrictMode })
    await act(async () => result.current.setIncluded([b.id, a.id]))
    expect(issues.mock.calls).toEqual([[{ ...scope, projectId: a.id }], [{ ...scope, projectId: b.id }]])
    await act(async () => pendingB.resolve({ kind: 'ok', value: [rowB] }))
    expect(result.current.pages.get(a.id)?.loading).toBe(true)
    expect(result.current.pages.get(b.id)?.issues).toEqual([rowB])
    await act(async () => result.current.setIncluded([b.id]))
    await act(async () => pendingA.resolve({ kind: 'ok', value: [rowA] }))
    expect(result.current.pages.has(a.id)).toBe(false)
    const lastRead = result.current.pages.get(b.id)?.updatedAt
    issues.mockResolvedValueOnce({ kind: 'transient', message: 'Try again' })
    await act(async () => result.current.retry(b.id))
    expect(result.current.pages.get(b.id)).toEqual({ issues: [rowB], updatedAt: lastRead, loading: false, error: 'Try again' })
    expect(issues.mock.calls.map(([at]) => at.projectId)).toEqual([a.id, b.id, b.id])
  })

  it('reuses a running read when a project is removed and re-included', async () => {
    const bridge = bridgeFor()
    const pendingA = deferred<Read<Issue[]>>()
    const pendingB = deferred<Read<Issue[]>>()
    const issues = vi.spyOn(bridge.linear, 'issues')
      .mockImplementation(at => at.projectId === a.id ? pendingA.promise : pendingB.promise)
    const verified = catalog()
    const accessLost = vi.fn()
    const { result } = renderHook(() => useProjectPages(bridge, verified, true, accessLost))

    await act(async () => result.current.setIncluded([a.id]))
    await act(async () => result.current.setIncluded([]))
    expect(result.current.pages.has(a.id)).toBe(false)
    await act(async () => {
      result.current.setIncluded([a.id])
      result.current.setIncluded([])
      result.current.setIncluded([a.id, b.id])
    })
    expect(issues.mock.calls.map(([at]) => at.projectId)).toEqual([a.id, b.id])
    await act(async () => pendingB.resolve({ kind: 'ok', value: [rowB] }))
    expect(result.current.pages.get(b.id)?.issues).toEqual([rowB])
    expect(result.current.pages.get(a.id)?.loading).toBe(true)
    await act(async () => pendingA.resolve({ kind: 'ok', value: [rowA] }))
    expect(result.current.pages.get(a.id)?.issues).toEqual([rowA])
  })

  it('starts up to three reads and pauses queued reads until the view returns', async () => {
    const bridge = bridgeFor()
    const c = { ...b, id: uuid(5) }
    const d = { ...b, id: uuid(6) }
    const verified = { ...catalog(), projects: [a, b, c, d] }
    const pending = deferred<Read<Issue[]>>()
    const issues = vi.spyOn(bridge.linear, 'issues').mockReturnValue(pending.promise)
    const { result, rerender } = renderHook(({ visible }) => useProjectPages(bridge, verified, visible, vi.fn()), {
      initialProps: { visible: true }, wrapper: StrictMode,
    })
    await act(async () => result.current.setIncluded([a.id, b.id, c.id, d.id]))
    expect(issues.mock.calls.map(([at]) => at.projectId)).toEqual([a.id, b.id, c.id])
    rerender({ visible: false })
    await act(async () => pending.resolve({ kind: 'ok', value: [] }))
    expect(issues).toHaveBeenCalledTimes(3)
    await act(async () => rerender({ visible: true }))
    expect(issues.mock.calls.map(([at]) => at.projectId)).toEqual([a.id, b.id, c.id, d.id])
  })

  it('drops inaccessible projects and supersedes an earlier generation on catalog refresh', async () => {
    const bridge = bridgeFor()
    const earlier = deferred<Read<Issue[]>>()
    const newerB = { ...rowB, title: 'Updated B' }
    const accessLost = vi.fn()
    const issues = vi.spyOn(bridge.linear, 'issues')
      .mockResolvedValueOnce({ kind: 'ok', value: [rowA] })
      .mockReturnValueOnce(earlier.promise)
      .mockResolvedValueOnce({ kind: 'ok', value: [newerB] })
    const { result, rerender } = renderHook(({ verified }) => useProjectPages(bridge, verified, true, accessLost), {
      initialProps: { verified: catalog() },
    })
    await act(async () => result.current.setIncluded([a.id, b.id]))
    expect(result.current.pages.get(a.id)?.issues).toEqual([rowA])
    await act(async () => rerender({ verified: { scope, projects: [b] } }))
    await act(async () => earlier.resolve({ kind: 'denied', message: 'Old request denied' }))
    expect(result.current.pages.has(a.id)).toBe(false)
    expect(result.current.pages.get(b.id)?.issues).toEqual([newerB])
    expect(issues.mock.calls.map(([at]) => at.projectId)).toEqual([a.id, b.id, b.id])
    expect(accessLost).not.toHaveBeenCalled()
  })

  it('clears pages on denial and ignores other outstanding reads', async () => {
    const bridge = bridgeFor()
    const pending = deferred<Read<Issue[]>>()
    const denial = { kind: 'denied', message: 'Signed out' } as const
    const accessLost = vi.fn()
    const verified = catalog()
    vi.spyOn(bridge.linear, 'issues').mockResolvedValueOnce({ kind: 'ok', value: [rowA] })
      .mockReturnValueOnce(pending.promise).mockResolvedValueOnce(denial)
    const { result } = renderHook(() => useProjectPages(bridge, verified, true, accessLost))
    await act(async () => result.current.setIncluded([a.id, b.id]))
    expect(result.current.pages.get(a.id)?.issues).toEqual([rowA])
    await act(async () => result.current.retry(a.id))
    expect(result.current.pages.size).toBe(0)
    expect(accessLost).toHaveBeenCalledWith(denial)
    await act(async () => pending.resolve({ kind: 'ok', value: [rowB] }))
    expect(result.current.pages.size).toBe(0)
  })

  it('isolates accounts when a project ID is shared', async () => {
    const bridge = bridgeFor()
    const old = deferred<Read<Issue[]>>()
    const next = deferred<Read<Issue[]>>()
    const nextScope = { ...scope, userId: uuid(8) }
    const accessLost = vi.fn()
    const issues = vi.spyOn(bridge.linear, 'issues').mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    const { result, rerender } = renderHook(({ verified }) => useProjectPages(bridge, verified, true, accessLost), {
      initialProps: { verified: catalog() },
    })
    await act(async () => result.current.setIncluded([a.id]))
    rerender({ verified: catalog(nextScope) })
    expect(result.current.pages.size).toBe(0)
    expect(accessLost).toHaveBeenCalledWith(projectPagesAccountChanged)
    await act(async () => result.current.setIncluded([a.id]))
    expect(issues).toHaveBeenLastCalledWith({ ...nextScope, projectId: a.id })
    await act(async () => old.resolve({ kind: 'ok', value: [rowA] }))
    expect(result.current.pages.get(a.id)?.updatedAt).toBeNull()
    expect(result.current.pages.get(a.id)?.issues).toEqual([])
    await act(async () => next.resolve({ kind: 'ok', value: [] }))
    expect(result.current.pages.get(a.id)?.updatedAt).not.toBeNull()
  })

  it('treats an issue from another project as a failed first load', async () => {
    const bridge = bridgeFor()
    const verified = catalog()
    vi.spyOn(bridge.linear, 'issues').mockResolvedValueOnce({ kind: 'ok', value: [rowB] })
    const { result } = renderHook(() => useProjectPages(bridge, verified, true, vi.fn()))
    await act(async () => result.current.setIncluded([a.id]))
    expect(result.current.pages.get(a.id)).toEqual({
      issues: [], updatedAt: null, loading: false, error: expect.any(String),
    })
  })
})
