import type { DatabaseSync } from 'node:sqlite'
import {
  compareProject, isProjectLaunch, isProjectTarget, launchMessage, sameLaunchTarget,
  type Launch, type Link, type Outcome, type ProjectLaunch, type ProjectOutcome, type Read,
} from '../../shared/linear'
import { discardReview, installation, StaleReview, verifySend } from '../plugins/review'
import { serialByKey } from '../serial'
import { parseNewSession, startSession, type SessionsDeps } from '../sessions'
import { findLaunch, linkRun } from '../store/linearSessions'
import { compare, preview } from './context'
import { ProjectContextTooLargeError, readProjectPreview } from './projectContext'
import { LinearAccessError, type LinearReader } from './reader'

const oneAtATime = serialByKey<string>()
type PendingLaunch = { source: string; controller: AbortController }

// Receipt lookups outlive the review consumed by the committed Send.
const pendingLaunches = new WeakMap<DatabaseSync, Set<PendingLaunch>>()

export function invalidatePluginLaunches(db: DatabaseSync, source: string): void {
  for (const launch of pendingLaunches.get(db) ?? []) {
    if (launch.source === source) launch.controller.abort()
  }
}

function trackPluginLaunch(db: DatabaseSync, source: string) {
  const pending = pendingLaunches.get(db) ?? new Set<PendingLaunch>()
  const controller = new AbortController()
  const launch = { source, controller }
  pending.add(launch)
  pendingLaunches.set(db, pending)
  return { signal: controller.signal, finish: () => pending.delete(launch) }
}

type Request = Launch | ProjectLaunch
type LaunchResult<T> = Read<T | ReturnType<typeof created>['value']>

function verifyTarget(link: Link, target: Request['review']['target']): void {
  if (!sameLaunchTarget(link, target)) {
    const item = isProjectTarget(target) ? 'project' : 'issue'
    throw new LinearAccessError('denied', `This launch belongs to another Linear ${item} or account.`)
  }
}

const created = (runId: string) => ({ kind: 'ok', value: { kind: 'created', runId } } as const)

/** Serialize new starts only. A committed receipt is available even while the provider is still starting. */
async function launch<T>(deps: SessionsDeps, reader: LinearReader, request: Request, signal: AbortSignal,
  prepare: (signal: AbortSignal, proof?: ReturnType<typeof verifySend>) => Promise<{ body: string } | { decision: T }>,
): Promise<LaunchResult<T | { kind: 'invalid'; message: string }>> {
  const { review, requestId } = request
  const { target } = review
  const { pluginSource } = deps
  const pending = pluginSource ? trackPluginLaunch(deps.db, pluginSource) : undefined
  const launchSignal = pending ? AbortSignal.any([signal, pending.signal]) : signal
  let approvalRevision = deps.pluginApprovalRevision
  function checkAccess() {
    if (!pluginSource) return
    const revision = installation(deps.db, pluginSource)
    if (pending?.signal.aborted || deps.pluginCurrent?.() === false ||
        (approvalRevision !== undefined && approvalRevision !== revision)) {
      throw new LinearAccessError('denied', 'Plugin access changed. Reopen Projects to review the session.')
    }
    approvalRevision = revision
  }

  async function recover(): Promise<ReturnType<typeof created> | null> {
    checkAccess()
    launchSignal.throwIfAborted()
    const prior = findLaunch(deps.db, requestId)
    if (!prior) return null
    verifyTarget(prior, target)
    if (deps.pluginSource && !deps.db.prepare('SELECT 1 FROM plugin_origins WHERE source=? AND run_id=?').get(deps.pluginSource, prior.runId)) {
      throw new LinearAccessError('denied', 'This receipt belongs to another source.')
    }
    // The item might have moved or gone away since delivery. Recheck the account without reading it.
    const { workspaceId, userId } = prior
    const { scope } = await reader.verify({ workspaceId, userId }, launchSignal)
    checkAccess()
    launchSignal.throwIfAborted()
    if (scope.workspaceId !== workspaceId || scope.userId !== userId) {
      throw new LinearAccessError('denied', 'The Linear account or workspace changed. Choose a project again.')
    }
    return created(prior.runId)
  }

  try {
    checkAccess()
    const prior = await recover()
    checkAccess()
    if (prior) return prior
    const result = await oneAtATime(requestId.toLowerCase(), async (): Promise<LaunchResult<T>> => {
      // Another send may have committed while this one waited its turn.
      const existing = await recover()
      checkAccess()
      if (existing) return existing

      const proof = pluginSource ? verifySend(deps.db, deps.pluginOwner, pluginSource, request) : undefined
      const operation = proof ? AbortSignal.any([launchSignal, proof.signal]) : launchSignal
      const fresh = await prepare(operation, proof)
      checkAccess()
      if ('decision' in fresh) return { kind: 'ok', value: fresh.decision }
      if (proof) {
        // The account can change while the connector fetches subsequent pages.
        const { workspaceId, userId } = target
        const { scope } = await reader.verify({ workspaceId, userId }, operation)
        checkAccess()
        proof.check()
        operation.throwIfAborted()
        if (scope.workspaceId !== workspaceId || scope.userId !== userId) {
          throw new LinearAccessError('denied', 'The Linear account changed. Choose a project again.')
        }
      }
      try {
        const run = await startSession(deps, request.input, undefined, run => {
          // Folder and model checks can finish after quit. Throw inside the creation transaction in that case.
          checkAccess()
          operation.throwIfAborted()
          linkRun(deps.db, run, request)
          if (deps.pluginSource && proof) {
            proof.commit()
            const id = deps.pluginSource.split(':')[2]!
            deps.db.prepare('INSERT INTO plugin_origins(plugin_id,source,run_id) VALUES(?,?,?)').run(id,deps.pluginSource,run.id)
          }
        }, { reference: fresh.body })
        checkAccess()
        return created(run.id)
      } catch (error) {
        checkAccess()
        // Once committed, even a failed provider start has a run of its own. Never start a replacement.
        const committed = findLaunch(deps.db, requestId)
        if (!committed) throw error
        verifyTarget(committed, target)
        return created(committed.runId)
      }
    })
    checkAccess()
    return result
  } catch (error) {
    if (pluginSource) {
      discardReview(deps.db, requestId)
      try { checkAccess() } catch (failure) { error = failure }
    }
    if (error instanceof StaleReview) return { kind: 'ok', value: { kind: 'invalid', message: error.message } }
    if (signal.aborted) return { kind: 'unavailable', message: 'Orbit is closing.' }
    if (error instanceof LinearAccessError) return { kind: error.kind, message: error.message }
    if (error instanceof ProjectContextTooLargeError) return { kind: 'transient', message: error.message, projectUrl: error.projectUrl }
    return { kind: 'transient', message: error instanceof Error ? error.message : 'Could not start this session. Try again.' }
  } finally {
    pending?.finish()
  }
}

export function startLinear(deps: SessionsDeps, reader: LinearReader, request: Launch, signal: AbortSignal): Promise<Read<Outcome>> {
  return launch<Outcome>(deps, reader, request, signal, async (signal, proof) => {
    const { review, acceptMissing } = request
    const build = async () => preview(review.target, await reader.detail(review.target, signal))
    const { result: fresh, changed } = proof ? await proof.replay(build) : { result: await build(), changed: false }
    signal.throwIfAborted()
    const decision = compare(review, fresh, acceptMissing)
    if (changed && decision.kind === 'ready') return { decision: { kind: 'changed', preview: fresh, sections: ['connector evidence'] } }
    return decision.kind === 'ready' ? { body: fresh.body } : { decision }
  })
}

export async function startProject(deps: SessionsDeps, reader: LinearReader, request: ProjectLaunch, signal: AbortSignal): Promise<Read<ProjectOutcome>> {
  if (!isProjectLaunch(request)) throw new Error('Invalid Linear project launch')
  const { review, acceptMissing } = request
  const { workspaceId, userId, projectId } = review.target
  const session = parseNewSession(request.input)
  const message = launchMessage(session.text, session.images)
  if ('kind' in message) return message
  return launch<ProjectOutcome>(deps, reader, { ...request, input: { ...session, ...message } }, signal, async (signal, proof) => {
    const build = () => readProjectPreview(reader, { workspaceId, userId, projectId }, signal)
    const { result: fresh, changed } = proof ? await proof.replay(build) : { result: await build(), changed: false }
    const decision = compareProject(review, fresh, acceptMissing)
    if (changed && decision.kind === 'ready') return { decision: { kind: 'changed', preview: fresh, sections: ['connector evidence'] } }
    return decision.kind === 'ready' ? { body: fresh.body } : { decision }
  })
}
