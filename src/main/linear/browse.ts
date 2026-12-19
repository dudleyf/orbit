import type { IssueMatch, Launch, Outcome, Preview, ProjectLaunch, ProjectOutcome, ProjectPreview, Read, Scope, Selection, Target, VerifiedScope } from '../../shared/linear'
import type { OrbitBridge } from '../../shared/types'
import type { SessionsDeps } from '../sessions'
import { preview } from './context'
import { ProjectContextTooLargeError, readProjectPreview } from './projectContext'
import { startLinear, startProject } from './start'
import { LinearAccessError, type LinearReader } from './reader'

export type LinearBrowser = Pick<OrbitBridge['linear'], 'catalog' | 'lookup' | 'issueProjects' | 'issues'> & {
  resolve(scope: Scope, ids: string[], cancel?: AbortSignal): Promise<Read<IssueMatch[]>>
  preview(at: Target, cancel?: AbortSignal): Promise<Read<Preview>>
  projectPreview(at: Selection, cancel?: AbortSignal): Promise<Read<ProjectPreview>>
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
  async function read<T>(load: (signal: AbortSignal) => Promise<T>, cancel?: AbortSignal): Promise<Read<T>> {
    if (quit.signal.aborted) return { kind: 'unavailable', message: 'Orbit is closing.' }
    try {
      const signal = cancel ? AbortSignal.any([quit.signal, cancel]) : quit.signal
      signal.throwIfAborted()
      return { kind: 'ok', value: await track(load(signal)) }
    } catch (error) {
      if (error instanceof ProjectContextTooLargeError) return { kind: 'transient', message: error.message, projectUrl: error.projectUrl }
      if (error instanceof LinearAccessError) return { kind: error.kind, message: error.message }
      return { kind: 'transient', message: error instanceof Error ? error.message : 'Could not read Linear. Try again.' }
    }
  }
  return {
    catalog: () => read(signal => reader.catalog(signal)),
    verify: scope => read(signal => reader.verify(scope, signal)),
    resolve: (scope, ids, cancel) => read(signal => reader.resolve(scope, ids, signal), cancel),
    lookup: (scope, number) => read(signal => reader.lookup(scope, number, signal)),
    issueProjects: (scope, issueIds) => read(signal => reader.issueProjects(scope, issueIds, signal)),
    issues: at => read(signal => reader.issues(at, signal)),
    preview: (at, cancel) => read(async signal => preview(at, await reader.detail(at, signal)), cancel),
    projectPreview: (at, cancel) => read(signal => readProjectPreview(reader, at, signal), cancel),
    start: (deps, request) => track(startLinear(deps, reader, request, quit.signal)),
    startProject: (deps, request) => track(startProject(deps, reader, request, quit.signal)),
    async dispose() {
      quit.abort()
      await Promise.allSettled(pending)
    },
  }
}
