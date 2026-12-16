import { useLayoutEffect, useMemo, useState } from 'react'
import { isUuid } from '../../shared/guards'
import type { Catalog, Issue, Read, Scope } from '../../shared/linear'
import type { OrbitBridge } from '../../shared/types'
import { read } from './linkDiscovery'

type Failure = Exclude<Read<never>, { kind: 'ok' }>
export type ProjectPage = { issues: Issue[]; updatedAt: string | null; loading: boolean; error: string | null }

type Source = { bridge: OrbitBridge; catalog: Catalog | null; visible: boolean; accessLost(failure: Failure): void }
type Snapshot = { bridge: OrbitBridge; catalog: Catalog | null; pages: ReadonlyMap<string, ProjectPage> }
type Request = { started: boolean }

export const projectPagesAccountChanged = { kind: 'denied', message: 'The Linear account changed. Choose a project again.' } as const

const empty: ReadonlyMap<string, ProjectPage> = new Map()
const sameAccount = (a: Scope, b: Scope) => a.workspaceId === b.workspaceId && a.userId === b.userId
const projectIds = (catalog: Catalog | null) => new Set(catalog?.projects.map(project => project.id).filter(isUuid))

function projectPages(publishSnapshot: (snapshot: Snapshot) => void) {
  const pages = new Map<string, ProjectPage>()
  // Running reads stay available for re-inclusion within the same catalog generation.
  const requests = new Map<string, Request>()
  let source: Source | undefined
  let allowed = new Set<string>()
  let attached = false
  let running = 0

  function publish() {
    if (source) publishSnapshot({ bridge: source.bridge, catalog: source.catalog, pages: new Map(pages) })
  }

  function queue(id: string) {
    if (!requests.has(id)) requests.set(id, { started: false })
    const prior = pages.get(id) ?? { issues: [], updatedAt: null }
    pages.set(id, { ...prior, loading: true, error: null })
  }

  function drain() {
    if (!attached || !source?.visible || !source.catalog) return
    const { bridge, catalog } = source
    for (const [projectId, request] of requests) {
      if (running >= 3) break
      if (request.started) continue
      request.started = true
      running++
      void load(projectId, request, bridge, catalog.scope)
    }
  }

  async function load(projectId: string, request: Request, bridge: OrbitBridge, scope: Scope) {
    const result = await read(bridge.linear.issues({ ...scope, projectId }))
    running--
    if (!attached) return
    const current = requests.get(projectId) === request
    if (current) requests.delete(projectId)
    const prior = current ? pages.get(projectId) : undefined
    if (!prior) {
      drain()
      return
    }
    if (result.kind !== 'ok' && result.kind !== 'transient') {
      requests.clear()
      pages.clear()
      allowed.clear()
      publish()
      source?.accessLost(result)
      return
    }
    if (result.kind === 'transient') {
      pages.set(projectId, { ...prior, loading: false, error: result.message })
    } else if (result.value.some(issue => issue.projectId !== projectId)) {
      pages.set(projectId, { ...prior, loading: false, error: 'Linear returned issues from a different project.' })
    } else {
      pages.set(projectId, { issues: result.value, updatedAt: new Date().toISOString(), loading: false, error: null })
    }
    publish()
    drain()
  }

  return {
    attach() { attached = true },
    detach() { attached = false },
    update(next: Source) {
      const old = source
      source = next
      if (old?.catalog !== next.catalog || old.bridge !== next.bridge) {
        const switched = old?.catalog && next.catalog && !sameAccount(old.catalog.scope, next.catalog.scope)
        allowed = projectIds(next.catalog)
        requests.clear()
        if (switched || old?.bridge !== next.bridge) pages.clear()
        for (const id of pages.keys()) {
          if (allowed.has(id)) queue(id)
          else pages.delete(id)
        }
        publish()
        if (switched) next.accessLost(projectPagesAccountChanged)
      }
      drain()
    },
    setIncluded(ids: readonly string[]) {
      if (!attached) return
      const included = new Set(ids.filter(id => allowed.has(id)))
      let changed = false
      for (const id of pages.keys()) {
        if (included.has(id)) continue
        if (!requests.get(id)?.started) requests.delete(id)
        pages.delete(id)
        changed = true
      }
      for (const id of included) {
        if (pages.has(id)) continue
        queue(id)
        changed = true
      }
      if (changed) publish()
      drain()
    },
    retry(id: string) {
      if (!attached || !pages.has(id) || requests.has(id)) return
      queue(id)
      publish()
      drain()
    },
    reload(id: string) {
      if (!attached || !allowed.has(id)) return
      // A verified move can make a running tree read older than the issue lookup.
      if (requests.get(id)?.started) requests.delete(id)
      if (!pages.has(id)) return
      queue(id)
      publish()
      drain()
    },
  }
}

export function useProjectPages(bridge: OrbitBridge, catalog: Catalog | null, visible: boolean, accessLost: (failure: Failure) => void): {
  pages: ReadonlyMap<string, ProjectPage>
  setIncluded(ids: readonly string[]): void
  retry(projectId: string): void
  reload(projectId: string): void
} {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [loader] = useState(() => projectPages(setSnapshot))
  useLayoutEffect(() => {
    loader.attach()
    return loader.detach
  }, [loader])
  useLayoutEffect(() => {
    loader.update({ bridge, catalog, visible, accessLost })
  }, [loader, bridge, catalog, visible, accessLost])

  // A render with a new identity or catalog must not expose projects from the previous render.
  const pages = useMemo(() => {
    if (!catalog || !snapshot?.catalog || snapshot.bridge !== bridge || !sameAccount(catalog.scope, snapshot.catalog.scope)) return empty
    if (snapshot.catalog === catalog) return snapshot.pages
    const allowed = projectIds(catalog)
    return new Map([...snapshot.pages].filter(([id]) => allowed.has(id)))
  }, [bridge, catalog, snapshot])
  return { pages, setIncluded: loader.setIncluded, retry: loader.retry, reload: loader.reload }
}
