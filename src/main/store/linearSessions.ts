import type { DatabaseSync } from 'node:sqlite'
import { sessionCardKey } from '../../shared/board'
import type { Launch, Link } from '../../shared/linear'
import type { Provider, Run } from '../../shared/types'
import { stmt } from './db'

/** Called in the new run's transaction. A duplicate receipt must roll back that run. */
export function linkRun(db: DatabaseSync, run: Run, request: Launch): void {
  const { workspaceId, userId, issueId } = request.review.target
  stmt(db, 'INSERT INTO linear_session_links (run_id, request_id, workspace_id, user_id, issue_id) VALUES (?, ?, ?, ?, ?)')
    .run(run.id, request.requestId, workspaceId, userId, issueId)
}

const LINK = `l.run_id AS runId, l.workspace_id AS workspaceId, l.user_id AS userId, l.issue_id AS issueId, r.started_at AS startedAt`
const FROM = 'FROM linear_session_links l JOIN runs r ON r.id = l.run_id'
type Receipt = Link & { runId: string }

export function findLaunch(db: DatabaseSync, requestId: string): Receipt | null {
  const row = stmt(db, `SELECT ${LINK} ${FROM} WHERE l.request_id = ?`).get(requestId)
  return (row as Receipt | undefined) ?? null
}

/** Keep every receipt until the account is known. Multiple runs can end up on the same native card. */
export function launchCards(db: DatabaseSync): [string, Receipt][] {
  const rows = stmt(db, `SELECT ${LINK}, r.provider, r.native_ref AS nativeRef ${FROM}`).all() as (Receipt & { provider: Provider; nativeRef: string | null })[]
  return rows.map(({ provider, nativeRef, ...link }) => [sessionCardKey(provider, nativeRef, link.runId), link])
}

/** A provider's native session can outlive the run that launched it. Its card keeps the original launch time. */
export function linksByCard(db: DatabaseSync): Map<string, Link> {
  return new Map(launchCards(db))
}
