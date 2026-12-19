import type { DatabaseSync } from 'node:sqlite'
import { sessionCardKey } from '../../shared/board'
import type { Launch, Link, ProjectLaunch, Scope } from '../../shared/linear'
import type { Provider, Run } from '../../shared/types'
import { stmt } from './db'

/** Called in the new run's transaction. A duplicate receipt must roll back that run. */
export function linkRun(db: DatabaseSync, run: Run, request: Launch | ProjectLaunch): void {
  const { target } = request.review
  const isProject = 'kind' in target
  const issueId = isProject ? null : target.issueId
  const projectId = isProject ? target.projectId : null
  stmt(db, `INSERT INTO linear_session_links (run_id, request_id, workspace_id, user_id, issue_id, project_id)
    VALUES (?, ?, ?, ?, ?, ?)`).run(run.id, request.requestId, target.workspaceId, target.userId, issueId, projectId)
}

const LINK = `l.run_id AS runId, l.workspace_id AS workspaceId, l.user_id AS userId,
  l.issue_id AS issueId, l.project_id AS projectId, r.started_at AS startedAt`
const FROM = 'FROM linear_session_links l JOIN runs r ON r.id = l.run_id'
type Receipt = Link & { runId: string }
type ReceiptRow = Scope & { runId: string; startedAt: number } & (
  | { issueId: string; projectId: null }
  | { issueId: null; projectId: string }
)

function receipt({ issueId, projectId, ...link }: ReceiptRow): Receipt {
  return projectId === null ? { ...link, issueId } : { ...link, directProjectId: projectId }
}

export function findLaunch(db: DatabaseSync, requestId: string): Receipt | null {
  const row = stmt(db, `SELECT ${LINK} ${FROM} WHERE l.request_id = ?`).get(requestId) as ReceiptRow | undefined
  return row ? receipt(row) : null
}

/** Keep every receipt until the account is known. Multiple runs can end up on the same native card. */
export function launchCards(db: DatabaseSync): [string, Receipt][] {
  const rows = stmt(db, `SELECT ${LINK}, r.provider, r.native_ref AS nativeRef ${FROM} ORDER BY l.rowid`)
    .all() as (ReceiptRow & { provider: Provider; nativeRef: string | null })[]
  return rows.map(({ provider, nativeRef, ...row }) => [sessionCardKey(provider, nativeRef, row.runId), receipt(row)])
}

/** A provider's native session can outlive the run that launched it. Its card keeps the original launch time. */
export function linksByCard(db: DatabaseSync): Map<string, Link> {
  return new Map(launchCards(db))
}
