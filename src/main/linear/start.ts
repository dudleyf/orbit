import type { Launch, Link, Outcome, Read, Target } from '../../shared/linear'
import { serialByKey } from '../serial'
import { startSession, type SessionsDeps } from '../sessions'
import { findLaunch, linkRun } from '../store/linearSessions'
import { compare, preview } from './context'
import { LinearAccessError, type LinearReader } from './reader'

const oneAtATime = serialByKey<string>()

function verifyTarget(link: Link, target: Target): void {
  if (link.workspaceId !== target.workspaceId || link.userId !== target.userId || link.issueId !== target.issueId) {
    throw new LinearAccessError('denied', 'This launch belongs to another Linear issue or account.')
  }
}

const created = (runId: string): Read<Outcome> => ({ kind: 'ok', value: { kind: 'created', runId } })

/** Serialize new starts only. A committed receipt is available even while the provider is still starting. */
export async function startLinear(deps: SessionsDeps, reader: LinearReader, request: Launch, signal: AbortSignal): Promise<Read<Outcome>> {
  const { review, requestId } = request
  const { target } = review

  async function recover(): Promise<Read<Outcome> | null> {
    signal.throwIfAborted()
    const prior = findLaunch(deps.db, requestId)
    if (!prior) return null
    verifyTarget(prior, target)
    // A ticket might have moved or gone away since delivery. Recheck the account without reading the ticket.
    const { scope } = await reader.catalog(signal)
    signal.throwIfAborted()
    if (scope.workspaceId !== prior.workspaceId || scope.userId !== prior.userId) {
      throw new LinearAccessError('denied', 'The Linear account or workspace changed. Choose a project again.')
    }
    return created(prior.runId)
  }

  try {
    const prior = await recover()
    if (prior) return prior
    return await oneAtATime(requestId.toLowerCase(), async (): Promise<Read<Outcome>> => {
      // Another send may have committed while this one waited its turn.
      const existing = await recover()
      if (existing) return existing

      // detail verifies both account IDs. No reference text from the renderer is used.
      const detail = await reader.detail(target, signal)
      signal.throwIfAborted()
      const fresh = preview(target, detail)
      const decision = compare(review, fresh, request.acceptMissing)
      if (decision.kind !== 'ready') return { kind: 'ok', value: decision }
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
    return { kind: 'transient', message: error instanceof Error ? error.message : 'Could not start this session. Try again.' }
  }
}
