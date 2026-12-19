import { lstat, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { errorMessage } from '../../../shared/errors'
import { pageOf } from '../../../shared/pages'
import { isPlainRef } from '../../../shared/runs'
import { OUTSIDE_STALE_AFTER_MS } from '../../../shared/status'
import { SUBAGENT_PAGE_ITEMS, subagentAtWork, type Subagent, type SubagentPage, type SubagentStatus } from '../../../shared/subagents'
import type { BackgroundJob } from '../../../shared/types'
import { isMissing } from '../../fsErrors'
import { parseCodexThread } from '../../outside/thread/codex'
import { COMPRESSED_SUFFIX, isCompressedRecord, readThreadRecord } from '../../outside/thread/tail'
import { mapLimited, warnOnce } from '../../skills/common'
import { remember } from '../claude/jobs'
import { CODEX_PAGE_SIZE, codexThreadPages, type CodexCaller } from './pages'
import type { Thread } from './protocol/v2/Thread'
import type { ThreadListParams } from './protocol/v2/ThreadListParams'
import { rolloutLastTurn, rolloutOpenTurn, type RolloutTurn } from './rollout'

/**
 * A sub-agent whose rollout has not been written for this long is not running, and its rollout is not read: a child
 * Codex stopped without ending its turn (the app quit under it) would otherwise read as running for good.
 */
export const SUBAGENT_QUIET_MS = OUTSIDE_STALE_AFTER_MS

/** A failure logged once, so an app-server Orbit cannot ask, or a rollout it cannot read, logs once, not on every scan. */
const logOnce = (message: string): void => warnOnce(message, message)

/**
 * Read only: the `thread_spawn` sub-agents of a Codex thread that are running now, as `agent` jobs for its card. The
 * children are listed by the app-server (thread/list with `parentThreadId`, spawn sources only, from its index without
 * a rollout scan), whose status says nothing about a thread another process runs. A child is running when its rollout
 * was written within SUBAGENT_QUIET_MS (a stat, nothing read past it) and its last turn is still open
 * (rolloutOpenTurn), whose latest step is the job's activity. A finished child is not listed, so a refresh drops it;
 * one with no rollout on disk (ephemeral) never shows, and one whose rollout cannot be read (EACCES) is left out alone,
 * logged once. A listing that fails (no app-server, a refusal) says nothing of the children, so it gives null, never
 * none: the caller keeps the jobs it knows, which a failed lookup must never read as all finished. Each distinct
 * failure is logged once.
 */
export async function codexSubagentJobs(codex: CodexCaller, parentThreadId: string, now = Date.now()): Promise<BackgroundJob[] | null> {
  const children: Thread[] = []
  try {
    // modelProviders []: every provider's, so a session on OpenRouter (its own model provider) has its sub-agents listed too.
    const params = { parentThreadId, sourceKinds: ['subAgentThreadSpawn' as const], useStateDbOnly: true, limit: CODEX_PAGE_SIZE, modelProviders: [] }
    for await (const page of codexThreadPages(codex, params)) children.push(...page)
  } catch (err) {
    logOnce(`could not list the codex sub-agents of thread ${parentThreadId}: ${errorMessage(err)}`)
    return null
  }
  const jobs = await Promise.all(children.map((c) => runningJob(c, now)))
  return jobs.filter((j): j is BackgroundJob => j !== null)
}

/**
 * A child as a running job, or null when it has no rollout, is quiet for SUBAGENT_QUIET_MS, or its last turn ended.
 * Its activity always carries its rollout's newest write, a step or not, so the job's own sign of life keeps it
 * counting (liveBackgroundJobs) on a row with no record read, as a session Orbit drives has.
 */
async function runningJob(child: Thread, now: number): Promise<BackgroundJob | null> {
  if (!child.path) return null
  try {
    const { mtimeMs } = await stat(child.path)
    if (now - mtimeMs > SUBAGENT_QUIET_MS) return null
    const turn = await rolloutOpenTurn(child.path)
    if (!turn) return null
    return {
      id: child.id,
      kind: 'agent',
      name: childName(child),
      startedAt: new Date(child.createdAt * 1000).toISOString(),
      activity: { ...(turn.step ?? { tool: null, text: null }), at: new Date(mtimeMs).toISOString() },
    }
  } catch (err) {
    // A rollout gone since the listing is a child that ended; one Orbit cannot read is this child's problem alone.
    if (!isMissing(err)) logOnce(`could not read the rollout of codex sub-agent ${child.id}: ${errorMessage(err)}`)
    return null
  }
}

/**
 * Every thread thread/list gives for `params`, archived or not, each once: it gives one or the other per call, and Codex
 * archives a session's sub-agents with the session. Throws when either listing fails.
 */
export async function listArchivedAndNot(codex: CodexCaller, params: Omit<ThreadListParams, 'cursor' | 'archived'>): Promise<Thread[]> {
  const listing = async (archived: boolean): Promise<Thread[]> => {
    const threads: Thread[] = []
    for await (const page of codexThreadPages(codex, { ...params, archived })) threads.push(...page)
    return threads
  }
  return [...new Map((await Promise.all([listing(false), listing(true)])).flat().map((t) => [t.id, t])).values()]
}

/**
 * Of threads listed under `nativeRef`, the ones in its own lineage, in the order they join: a thread joins once its
 * parent has (or when it names none, as the server listed it under this session), grown until it takes in no more. A
 * thread under a descendant outside the listing (an interactive thread with a parent, which has its own card) is that
 * thread's, so it is left out.
 */
export function inLineage(threads: readonly Thread[], nativeRef: string): Thread[] {
  const lineage = new Set([nativeRef])
  const joinedAll: Thread[] = []
  let left = threads.filter((t) => t.id !== nativeRef)
  for (;;) {
    const joined = left.filter((t) => t.parentThreadId === null || lineage.has(t.parentThreadId))
    if (!joined.length) return joinedAll
    for (const t of joined) lineage.add(t.id)
    joinedAll.push(...joined)
    left = left.filter((t) => !lineage.has(t.id))
  }
}

/**
 * The `thread_spawn` sub-agents of a thread at any depth (a sub-agent's own included), archived or not, from the
 * app-server's index alone (no rollout scan). Spawned ones only: Codex's own review, compaction and guardian threads
 * are not work the session handed out. Throws when the listing fails.
 */
async function spawnedDescendants(codex: CodexCaller, nativeRef: string) {
  // modelProviders []: every provider's, so a session on OpenRouter (its own model provider) has its sub-agents listed too.
  const listed = await listArchivedAndNot(codex, { ancestorThreadId: nativeRef, sourceKinds: ['subAgentThreadSpawn'], useStateDbOnly: true, limit: CODEX_PAGE_SIZE, modelProviders: [] })
  const found = inLineage(listed.filter((t) => spawnSource(t) !== null), nativeRef)
  const byParent = childPaths.get(codex) ?? new Map<string, Map<string, ChildRecord>>()
  const previous = byParent.get(nativeRef)
  const paths = new Map<string, ChildRecord>()
  for (const child of found) {
    if (!child.path || child.ephemeral) continue
    const known = previous?.get(child.id)
    paths.set(child.id, known?.path === child.path ? known : { path: child.path })
  }
  childPaths.set(codex, byParent)
  remember(byParent, nativeRef, paths, 128)
  return { found, paths }
}

/** A child's name as Codex gives it: its nickname, role or name, else its task's first line; null when it has none. */
const childName = (child: Thread): string | null =>
  child.agentNickname?.trim() || child.agentRole?.trim() || child.name?.trim() || child.preview.trim().split('\n')[0] || null

/** The child source carries the spawn depth. Other sub-agent sources are internal Codex work. */
function spawnSource(child: Thread) {
  const source = child.source
  const sub = source && typeof source === 'object' && 'subAgent' in source ? source.subAgent : null
  return sub && typeof sub === 'object' && 'thread_spawn' in sub ? sub.thread_spawn : null
}

/** Rollout paths come from the app-server's index, scoped to its caller and the parent that listed them. */
interface ChildRecord {
  path: string
  // Retain the last read for every child in the current listing, including large families.
  cached?: { revision: string; turn: RolloutTurn }
}
const childPaths = new WeakMap<CodexCaller, Map<string, Map<string, ChildRecord>>>()
const READ_AT_ONCE = 4

async function subagentRollout(path: string) {
  if (!isAbsolute(path) || (!path.endsWith('.jsonl') && !path.endsWith('.jsonl' + COMPRESSED_SUFFIX))) return null
  for (const candidate of isCompressedRecord(path) ? [path] : [path, path + COMPRESSED_SUFFIX]) {
    try {
      const info = await lstat(candidate)
      return info.isFile() ? { path: candidate, info } : null
    } catch (err) {
      if (!isMissing(err)) throw err
    }
  }
  return null
}

/**
 * Read only, for one open session (never the board's scan): every `thread_spawn` sub-agent of Codex thread
 * `nativeRef`, at any depth, newest started first. The app-server lists them from its index, as the background jobs
 * list does; then each rollout is stat'd and, unless its last read found its turn ended and it has not been written
 * since, its tail read (rolloutLastTurn). One whose turn is open, or that has started none yet, is working while it or
 * its session (written at `sessionActiveAt`) was active lately (subagentAtWork, the rule the Claude reads and the
 * background jobs list share), else unfinished; one whose turn was aborted is stopped; else finished. Codex compresses a
 * rollout only once its thread is done, so its final outcome is read once and cached. A child with no
 * rollout on disk (ephemeral, or gone) is left out: there is nothing to open. A listing that fails throws (the caller
 * keeps what it showed); a rollout Orbit cannot read is left out alone, logged once.
 */
export async function readCodexSubagents(codex: CodexCaller, nativeRef: string, parentActivity: () => Promise<string | null>, now = Date.now()): Promise<Subagent[]> {
  const { found, paths } = await spawnedDescendants(codex, nativeRef)
  // Looking for an archived rollout can walk the entire history. Only quiet, unfinished children need it.
  let activity: Promise<string | null> | undefined
  const sessionActiveAt = () => activity ??= parentActivity()
  const read = await mapLimited(found, READ_AT_ONCE, (c) => subagentOf(c, paths.get(c.id), sessionActiveAt, now))
  return read.filter((s): s is Subagent => s !== null).sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
}

async function subagentOf(child: Thread, listed: ChildRecord | undefined, sessionActiveAt: () => Promise<string | null>, now: number): Promise<Subagent | null> {
  if (!listed) return null
  try {
    const record = await subagentRollout(listed.path)
    if (!record) return null
    const { path, info: { ino, size, mtimeMs, ctimeMs } } = record
    const lastActiveAt = new Date(mtimeMs).toISOString()
    let status: SubagentStatus
    let step: Subagent['step'] = null
    const known = listed.cached
    const revision = [ino, size, mtimeMs, ctimeMs].join(':')
    const turn = known?.revision === revision ? known.turn : await rolloutLastTurn(path)
    if (!turn) return null
    listed.cached = { revision, turn }
    // Whether one not ended is at work depends on the time, so it is decided on every read, never kept.
    if (turn.state === 'open' || turn.state === 'unstarted') {
      const live = !isCompressedRecord(path) && (subagentAtWork(lastActiveAt, null, now) || subagentAtWork(null, await sessionActiveAt(), now))
      status = live ? 'working' : 'unfinished'
      if (status === 'working') step = turn.step
    } else status = turn.state === 'aborted' ? 'stopped' : 'finished'
    return {
      id: child.id,
      name: childName(child) ?? 'Sub-agent',
      status,
      startedAt: new Date(child.createdAt * 1000).toISOString(),
      lastActiveAt,
      step,
      workflowRunId: null,
      depth: spawnSource(child)?.depth ?? 1,
    }
  } catch (err) {
    if (!isMissing(err)) logOnce(`could not read the rollout of codex sub-agent ${child.id}: ${errorMessage(err)}`)
    return null
  }
}

/**
 * Read only: a page of one spawned sub-agent's conversation (SubagentPage), its rollout read as a session's is (plain
 * or compressed: readThreadRecord); null when `id` is not a sub-agent of `nativeRef`, or has no rollout on disk. Its
 * path is the one the last listing gave, unless nothing is there now, when it is listed again.
 */
export async function readCodexSubagentPage(codex: CodexCaller, nativeRef: string, id: string, cursor: string | null): Promise<SubagentPage | null> {
  if (!isPlainRef(id) || id === nativeRef) return null
  const found = async () => {
    const listed = childPaths.get(codex)?.get(nativeRef)?.get(id)
    return listed ? subagentRollout(listed.path) : null
  }
  // Codex moves a rollout when it archives the thread. Refresh the index if the cached path is gone.
  const record = await found() ?? await spawnedDescendants(codex, nativeRef).then(found)
  if (!record) return null
  const read = await readThreadRecord(record.path, parseCodexThread)
  return read && pageOf(read.thread.items, cursor, SUBAGENT_PAGE_ITEMS)
}
