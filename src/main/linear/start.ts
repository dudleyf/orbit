import {
  compareProject, isProjectLaunch, isProjectTarget, launchMessage, sameLaunchTarget,
  type Launch, type Link, type Outcome, type ProjectLaunch, type ProjectOutcome, type Read,
} from '../../shared/linear'
import { serialByKey } from '../serial'
import { parseNewSession, startSession, type SessionsDeps } from '../sessions'
import { findLaunch, linkRun } from '../store/linearSessions'
import { compare, preview } from './context'
import { ProjectContextTooLargeError, readProjectPreview } from './projectContext'
import { LinearAccessError, type LinearReader } from './reader'

const oneAtATime = serialByKey<string>()

type Request = Launch | ProjectLaunch

function verifyTarget(link: Link, target: Request['review']['target']): void {
  if (!sameLaunchTarget(link, target)) {
    const item = isProjectTarget(target) ? 'project' : 'issue'
    throw new LinearAccessError('denied', `This launch belongs to another Linear ${item} or account.`)
  }
}

const created = (runId: string) => ({ kind: 'ok', value: { kind: 'created', runId } } as const)

/** Serialize new starts only. A committed receipt is available even while the provider is still starting. */
async function launch<T>(deps: SessionsDeps, reader: LinearReader, request: Request, signal: AbortSignal,
  prepare: () => Promise<{ body: string } | { decision: T }>,
): Promise<Read<T | ReturnType<typeof created>['value']>> {
  const { review, requestId } = request
  const { target } = review

  async function recover(): Promise<ReturnType<typeof created> | null> {
    signal.throwIfAborted()
    const prior = findLaunch(deps.db, requestId)
    if (!prior) return null
    verifyTarget(prior, target)
    // The item might have moved or gone away since delivery. Recheck the account without reading it.
    const { workspaceId, userId } = prior
    const { scope } = await reader.verify({ workspaceId, userId }, signal)
    signal.throwIfAborted()
    if (scope.workspaceId !== workspaceId || scope.userId !== userId) {
      throw new LinearAccessError('denied', 'The Linear account or workspace changed. Choose a project again.')
    }
    return created(prior.runId)
  }

  try {
    const prior = await recover()
    if (prior) return prior
    return await oneAtATime(requestId.toLowerCase(), async () => {
      // Another send may have committed while this one waited its turn.
      const existing = await recover()
      if (existing) return existing

      const fresh = await prepare()
      if ('decision' in fresh) return { kind: 'ok', value: fresh.decision }
      try {
        const run = await startSession(deps, request.input, undefined, run => {
          // Folder and model checks can finish after quit. Throw inside the creation transaction in that case.
          signal.throwIfAborted()
          linkRun(deps.db, run, request)
        }, fresh.body)
        return created(run.id)
      } catch (error) {
        // Once committed, even a failed provider start has a run of its own. Never start a replacement.
        const committed = findLaunch(deps.db, requestId)
        if (!committed) throw error
        verifyTarget(committed, target)
        return created(committed.runId)
      }
    })
  } catch (error) {
    if (signal.aborted) return { kind: 'unavailable', message: 'Orbit is closing.' }
    if (error instanceof LinearAccessError) return { kind: error.kind, message: error.message }
    if (error instanceof ProjectContextTooLargeError) return { kind: 'transient', message: error.message, projectUrl: error.projectUrl }
    return { kind: 'transient', message: error instanceof Error ? error.message : 'Could not start this session. Try again.' }
  }
}

export function startLinear(deps: SessionsDeps, reader: LinearReader, request: Launch, signal: AbortSignal): Promise<Read<Outcome>> {
  return launch<Outcome>(deps, reader, request, signal, async () => {
    const { review, acceptMissing } = request
    const detail = await reader.detail(review.target, signal)
    signal.throwIfAborted()
    const fresh = preview(review.target, detail)
    const decision = compare(review, fresh, acceptMissing)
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
  return launch<ProjectOutcome>(deps, reader, { ...request, input: { ...session, ...message } }, signal, async () => {
    const fresh = await readProjectPreview(reader, { workspaceId, userId, projectId }, signal)
    const decision = compareProject(review, fresh, acceptMissing)
    return decision.kind === 'ready' ? { body: fresh.body } : { decision }
  })
}
