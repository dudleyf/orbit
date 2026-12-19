import type { ConversationPage } from './pages'
import { backgroundFresh } from './status'
import type { ThreadItem } from './thread'
import type { BackgroundJob, SessionStep } from './types'

/**
 * Where a subagent stands, only as far as its records say: at work; finished; stopped
 * (a person or its session stopped it); or unfinished (no finish recorded, and no longer at work: cut off when its
 * session's process died, or a record that ends without saying). Nothing records a failure apart from a finish, so
 * there is no failed.
 */
export type SubagentStatus = 'working' | 'finished' | 'stopped' | 'unfinished'

/** A conversation a session handed work to, as a session's subagents read gives it: the same shape whatever the agent. */
export interface Subagent {
  /** Its id, the same on every read: the agent's own, or `<workflow run>/<agent>` for a workflow's agent. */
  id: string
  /** What it was asked to do, on one line. */
  name: string
  status: SubagentStatus
  /** ISO times its record began and was last written; null when unknown. */
  startedAt: string | null
  lastActiveAt: string | null
  /** While it works, what it is doing: its latest tool call or line of text. Null otherwise. */
  step: SessionStep | null
  /** The workflow run it belongs to; null for one the session started itself. */
  workflowRunId: string | null
  /** How deep it was started: 1 by the session itself, 2 by one of its subagents, and so on. */
  depth: number
}

/** A page of a subagent's conversation, read from its newest back; its cursor is the id of the item a page ends before. */
export type SubagentPage = ConversationPage<ThreadItem>

/** How many thread items one page of a subagent's conversation holds. */
export const SUBAGENT_PAGE_ITEMS = 80

/**
 * The one rule for whether a subagent with no end recorded is still at work, as the background jobs list decides it
 * (liveBackgroundJobs): it, or its session, was written within BACKGROUND_STALE_AFTER_MS of `now`.
 */
export function subagentAtWork(lastActiveAt: string | null, sessionActiveAt: string | null, now: number): boolean {
  const at = Math.max(lastActiveAt ? Date.parse(lastActiveAt) || 0 : 0, sessionActiveAt ? Date.parse(sessionActiveAt) || 0 : 0)
  return at > 0 && backgroundFresh(at, now)
}

/** How often an open session's subagents, and an open running subagent's conversation, are read again. */
export const SUBAGENTS_POLL_MS = 3_000

/** How often an open session's subagents are read while none works, to see a new one start. */
export const SUBAGENTS_IDLE_POLL_MS = 15_000

/**
 * The subagents a background job (the task list's row) is: an agent job is the subagent of its id; a workflow job is
 * its run's agents, newest started first (as the list gives them). Empty for a shell or a loop, or one not read yet.
 */
export function subagentsOfJob(agents: readonly Subagent[], job: Pick<BackgroundJob, 'id' | 'kind' | 'runId'>): Subagent[] {
  if (job.kind === 'agent') return agents.filter((s) => s.id === job.id)
  if (job.kind === 'workflow' && job.runId) return agents.filter((s) => s.workflowRunId === job.runId)
  return []
}
