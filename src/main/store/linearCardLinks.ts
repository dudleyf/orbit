import type { DatabaseSync } from 'node:sqlite'
import { parseCardKey } from '../../shared/board'
import { isUuid } from '../../shared/guards'
import type { Scope } from '../../shared/linear'
import { isProjectTitle, launchEntry, versionMatches, type LinkBook, type LinkEdit, type LinkEntry } from '../../shared/linearLinks'
import { stmt, transaction } from './db'
import { launchCards } from './linearSessions'

type Row = Omit<LinkEntry, 'related' | 'directProjectId'> & Scope & { cardKey: string; directProjectId: string | null; related: string }

/** Manual edits take precedence over the current launch, then inference. Only card keys cross account boundaries. */
export function cardLinks(db: DatabaseSync, scope: Scope): LinkBook {
  const entries: LinkBook['entries'] = {}
  const blocked = new Set<string>()
  for (const [key, link] of launchCards(db)) {
    blocked.add(key)
    if (link.workspaceId !== scope.workspaceId || link.userId !== scope.userId) continue
    if (entries[key] && entries[key].startedAt <= link.startedAt) continue
    entries[key] = launchEntry(link)
  }
  const rows = stmt(db, `SELECT card_key AS cardKey, workspace_id AS workspaceId, user_id AS userId,
    primary_id AS "primary", project_id AS directProjectId, related_ids AS related, source, started_at AS startedAt, revision
    FROM linear_card_links`).all() as Row[]
  for (const { cardKey, workspaceId, userId, directProjectId, related, ...entry } of rows) {
    blocked.add(cardKey)
    if (workspaceId !== scope.workspaceId || userId !== scope.userId) continue
    // A receipt can move again. Derive its destination and order from the runs that still share this card.
    const launch = entries[cardKey]
    entries[cardKey] = launch && entry.source !== 'manual'
      ? { ...launch, revision: entry.revision }
      : { ...entry, ...(directProjectId === null ? {} : { directProjectId }), related: JSON.parse(related) }
  }
  return { entries, blocked: [...blocked] }
}

/** A run or an outside session can keep the root alive. A temporary key expires when its native ref arrives. */
function rootStart(db: DatabaseSync, key: string): number | null {
  const card = parseCardKey(key)
  let root
  if (card?.kind === 'run') {
    root = stmt(db, 'SELECT started_at FROM runs WHERE id = ? AND native_ref IS NULL AND parent_ref IS NULL').get(card.runId)
  } else if (card?.kind === 'session') {
    root = stmt(db, `SELECT min(started_at) AS started_at FROM (
      SELECT started_at, parent_ref, 1 AS tracked FROM runs WHERE provider = ? AND native_ref = ?
      UNION ALL
      SELECT coalesce(session_started_at, last_activity_at), parent_ref, state = 'new' FROM external_sessions
      WHERE provider = ? AND native_ref = ? AND state <> 'dismissed'
    ) HAVING max(tracked) AND count(parent_ref) = 0`).get(card.provider, card.nativeRef, card.provider, card.nativeRef)
  }
  return typeof root?.started_at === 'number' ? root.started_at : null
}

function issueId(id: string): string {
  if (!isUuid(id)) throw new Error('Invalid Linear issue identity.')
  return id.toLowerCase()
}

/** Read one book and commit the whole set together, even when discovery fills many cards at once. */
export function saveCardLinks(db: DatabaseSync, scope: Scope, edits: LinkEdit | LinkEdit[]): LinkBook {
  return transaction(db, () => {
    const { entries, blocked } = cardLinks(db, scope)
    const claimed = new Set(blocked)
    const seen = new Set<string>()
    for (const edit of Array.isArray(edits) ? edits : [edits]) {
      const { cardKey, source, expectedRevision } = edit
      if (seen.has(cardKey)) throw new Error('Duplicate session card.')
      seen.add(cardKey)
      const start = rootStart(db, cardKey)
      if (start === null) throw new Error('This session is no longer a root card.')
      const previous = entries[cardKey]
      if (!versionMatches(previous, edit)) throw new Error('The Linear links changed. Refresh and try again.')
      const primary = edit.primary === null ? null : issueId(edit.primary)
      if (edit.directProjectId !== undefined && !isUuid(edit.directProjectId)) throw new Error('Invalid Linear project identity.')
      const directProjectId = edit.directProjectId?.toLowerCase()
      if (primary && directProjectId) throw new Error('Choose one Linear destination.')
      const related = Array.from(edit.related, issueId)
      if (source !== 'manual') {
        const projectTitle = directProjectId && isProjectTitle(source, edit.candidate)
        if (claimed.has(cardKey) || (!primary && !projectTitle) || related.length) throw new Error('Cannot automatically link this session.')
      }
      const destination = primary ?? directProjectId
      if (related.length && (!destination || related.includes(destination) || new Set(related).size !== related.length)) {
        throw new Error('Related issues require a destination and must be distinct from it and each other.')
      }
      const startedAt = previous?.startedAt ?? start
      const revision = expectedRevision + 1
      stmt(db, `INSERT INTO linear_card_links (card_key, workspace_id, user_id, primary_id, project_id, related_ids, source, started_at, revision)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET primary_id = excluded.primary_id, project_id = excluded.project_id, related_ids = excluded.related_ids,
          source = excluded.source, started_at = excluded.started_at, revision = excluded.revision`)
        .run(cardKey, scope.workspaceId, scope.userId, primary, directProjectId ?? null, JSON.stringify(related), source, startedAt, revision)
      entries[cardKey] = { primary, ...(directProjectId === undefined ? {} : { directProjectId }), related, source, startedAt, revision }
      claimed.add(cardKey)
    }
    return { entries, blocked: [...claimed] }
  })
}

/** Called inside setNativeRef, even for a card with no group or pin. Manual choices outrank launches and inference. */
export function rekeyCardLinks(db: DatabaseSync, runId: string, from: string, to: string): boolean {
  const launches = stmt(db, `SELECT l.workspace_id AS workspaceId, l.user_id AS userId, l.run_id AS runId
    FROM runs moved JOIN runs r USING (provider, native_ref) JOIN linear_session_links l ON l.run_id = r.id
    WHERE moved.id = ?`).all(runId) as (Scope & { runId: string })[]
  const claimed = launches.length || stmt(db, 'SELECT 1 FROM linear_card_links WHERE card_key = ?').get(to)
  // A native decision wins a tie. Replacing inference invalidates edits still open on the native card.
  const moved = stmt(db, `INSERT INTO linear_card_links (card_key, workspace_id, user_id, primary_id, project_id, related_ids, source, started_at, revision)
    SELECT ?, workspace_id, user_id, primary_id, project_id, related_ids, source, started_at, revision FROM linear_card_links
    WHERE card_key = ? AND (source = 'manual' OR ?)
    ON CONFLICT DO UPDATE SET primary_id = excluded.primary_id, project_id = excluded.project_id, related_ids = excluded.related_ids,
      source = excluded.source, started_at = excluded.started_at, revision = max(revision, excluded.revision) + 1
    WHERE source <> 'manual' AND excluded.source = 'manual'`).run(to, from, claimed ? 0 : 1)
  // A receipt leaving or joining a card can change which destination an editor sees. Keep the underlying
  // inference and advance its revision on both sides. Untouched launches still project at revision zero.
  const launch = launches.find(link => link.runId === runId)
  if (launch) {
    stmt(db, `UPDATE linear_card_links SET revision = revision + 1
      WHERE card_key IN (?, ?) AND workspace_id = ? AND user_id = ? AND source <> 'manual'`)
      .run(from, to, launch.workspaceId, launch.userId)
  }
  const removed = rootStart(db, from) === null && stmt(db, 'DELETE FROM linear_card_links WHERE card_key = ?').run(from).changes
  return !!(launches.length || moved.changes || removed)
}
