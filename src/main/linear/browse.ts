import type { Launch, Outcome, ProjectLaunch, ProjectOutcome, Read, Scope, VerifiedScope } from '../../shared/linear'
import type { OrbitBridge } from '../../shared/types'
import type { SessionsDeps } from '../sessions'
import { preview } from './context'
import { ProjectContextTooLargeError, readProjectPreview } from './projectContext'
import { startLinear, startProject } from './start'
import { LinearAccessError, type LinearReader } from './reader'

export type LinearBrowser = Pick<OrbitBridge['linear'], 'catalog' | 'resolve' | 'lookup' | 'issueProjects' | 'issues' | 'preview' | 'projectPreview'> & {
  verify(scope?: Scope): Promise<Read<VerifiedScope>>
  start(deps: SessionsDeps, request: Launch): Promise<Read<Outcome>>
  startProject(deps: SessionsDeps, request: ProjectLaunch): Promise<Read<ProjectOutcome>>
  dispose(): Promise<void>
}

/** Independent reads, including simultaneous reads of different issues. Quit waits for every reader's server.close(). */
export function createBrowser(reader: LinearReader): LinearBrowser {
  const quit = new AbortController()
  const pending = new Set<Promise<unknown>>()
  async function track<T>(request: Promise<T>): Promise<T> {
    pending.add(request)
    try {
      return await request
    } finally {
      pending.delete(request)
    }
  }
  async function read<T>(load: (signal: AbortSignal) => Promise<T>): Promise<Read<T>> {
    if (quit.signal.aborted) return { kind: 'unavailable', message: 'Orbit is closing.' }
    try {
      return { kind: 'ok', value: await track(load(quit.signal)) }
    } catch (error) {
      if (error instanceof ProjectContextTooLargeError) return { kind: 'transient', message: error.message, projectUrl: error.projectUrl }
      if (error instanceof LinearAccessError) return { kind: error.kind, message: error.message }
      return { kind: 'transient', message: error instanceof Error ? error.message : 'Could not read Linear. Try again.' }
    }
  }
  return {
    catalog: () => read(signal => reader.catalog(signal)),
    verify: scope => read(signal => reader.verify(scope, signal)),
    resolve: (scope, ids) => read(signal => reader.resolve(scope, ids, signal)),
    lookup: (scope, number) => read(signal => reader.lookup(scope, number, signal)),
    issueProjects: (scope, issueIds) => read(signal => reader.issueProjects(scope, issueIds, signal)),
    issues: at => read(signal => reader.issues(at, signal)),
    preview: at => read(async signal => preview(at, await reader.detail(at, signal))),
    projectPreview: at => read(signal => readProjectPreview(reader, at, signal)),
    start: (deps, request) => track(startLinear(deps, reader, request, quit.signal)),
    startProject: (deps, request) => track(startProject(deps, reader, request, quit.signal)),
    async dispose() {
      quit.abort()
      await Promise.allSettled(pending)
    },
  }
}
