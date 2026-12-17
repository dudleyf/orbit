import type { DatabaseSync } from 'node:sqlite'
import { isUuid } from '../../src/shared/guards'
import { isSessionCardKey } from '../../src/shared/board'
import { accountKey } from '../../src/shared/linearStack'
import { publicRef } from '../../src/main/plugins/cards'
import type { Records } from '../../src/main/plugins/records'
import { preferences } from './preferences'

type Receipt = {
  workspace_id: string
  user_id: string
  run_id: string
  request_id: string
  issue_id: string | null
  project_id: string | null
  provider: string
  native_ref: string | null
  started_at: number
}
type Edit = {
  workspace_id: string
  user_id: string
  card_key: string
  primary_id: string | null
  project_id: string | null
  source: string
  started_at: number
  related_ids: string
  revision: number
}
export type Account = {
  workspace: string
  account: string
  origins: Receipt[]
  book: Records['book']
  settings: Map<string, string>
}
export type Access = Record<string, string[]>

function projectColumn(db: DatabaseSync, table: string, columns: string) {
  const names = db
    .prepare('PRAGMA table_info(' + table + ')')
    .all()
    .map((row) => row.name)
  const expected = columns.split(' ')
  const project = names.includes('project_id')
  if (!expected.every((column) => names.includes(column)) || names.length !== expected.length + Number(project)) {
    throw new Error('Unsupported ' + table + ' schema')
  }
  return project ? 'l.project_id' : 'NULL AS project_id'
}

export function convert(db: DatabaseSync, source: string, access: Access) {
  const accounts = new Map<string, Account>()
  function bucket(workspace: string, account: string): Account {
    if (!isUuid(workspace) || !isUuid(account)) throw new Error('Invalid Linear account')
    const key = accountKey({ workspaceId: workspace, userId: account })
    if (!accounts.has(key))
      accounts.set(key, { workspace, account, origins: [], book: { entries: {} }, settings: new Map() })
    return accounts.get(key)!
  }
  const sessionProject = projectColumn(db, 'linear_session_links', 'run_id request_id workspace_id user_id issue_id')
  const cardProject = projectColumn(
    db,
    'linear_card_links',
    'card_key workspace_id user_id primary_id related_ids source started_at revision',
  )
  const origins = db
    .prepare(
      `SELECT l.workspace_id,l.user_id,l.run_id,l.request_id,l.issue_id,${sessionProject},
    r.provider,r.native_ref,r.started_at FROM linear_session_links l LEFT JOIN runs r ON r.id=l.run_id ORDER BY l.rowid`,
    )
    .all() as Receipt[]
  const aliases = new Map<string, string>()
  for (const row of db.prepare('SELECT id,provider,native_ref FROM runs WHERE native_ref IS NOT NULL').iterate()) {
    aliases.set('run:' + row.id, row.provider + ':' + row.native_ref)
  }
  const refFor = (card: string) => publicRef(source, aliases.get(card) ?? card)
  const requests = new Set<string>()
  for (const row of origins) {
    if (
      !row.provider ||
      !row.run_id ||
      !row.request_id ||
      requests.has(row.request_id.toLowerCase()) ||
      !isUuid(row.issue_id ?? row.project_id) ||
      (row.issue_id && row.project_id)
    )
      throw new Error('Invalid launch receipt')
    requests.add(row.request_id.toLowerCase())
    bucket(row.workspace_id, row.user_id).origins.push(row)
  }
  const edits = db
    .prepare(
      `SELECT l.workspace_id,l.user_id,l.card_key,l.primary_id,${cardProject},
    l.source,l.started_at,l.related_ids,l.revision FROM linear_card_links l ORDER BY l.rowid`,
    )
    .all() as Edit[]
  for (const row of edits) {
    const { primary_id: primary, project_id: directProjectId, source, started_at: order, revision } = row
    const related: unknown = JSON.parse(row.related_ids)
    const destination = primary ?? directProjectId
    if (
      !isSessionCardKey(row.card_key) ||
      !Number.isSafeInteger(order) ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      (primary !== null && !isUuid(primary)) ||
      (directProjectId !== null && !isUuid(directProjectId)) ||
      (primary && directProjectId) ||
      !['manual', 'title', 'message', 'worktree', 'branch'].includes(source) ||
      !Array.isArray(related) ||
      !related.every(isUuid) ||
      new Set(related).size !== related.length ||
      (related.length && (!destination || related.includes(destination) || source !== 'manual')) ||
      (source !== 'manual' && !primary && !(source === 'title' && directProjectId))
    )
      throw new Error('Invalid card edit')
    const { entries } = bucket(row.workspace_id, row.user_id).book
    const ref = refFor(row.card_key)
    if (entries[ref]) throw new Error('Conflicting aliases on the same card')
    entries[ref] = { primary, directProjectId, source, order, revision, related }
  }
  for (const row of db.prepare("SELECT key,value FROM settings WHERE key LIKE 'linear.%' ORDER BY key").iterate()) {
    const [, ws, user, suffix] =
      /^linear\.([^.]+)\.([^.]+)\.(mine|working|project|stack|stackScroll|[^.]+\.view)$/.exec(String(row.key)) ?? []
    if (ws && user && suffix) bucket(ws, user).settings.set(suffix, String(row.value))
  }
  return [...accounts].map(([key, { workspace, account, book, origins, settings }]) => {
    const payload = JSON.stringify({ book, ...preferences(settings, access[key] ?? [], book, refFor) })
    if (Buffer.byteLength(payload) > 4_194_304) throw new Error('Record limit exceeded')
    return { workspace, account, origins, payload, edits: Object.keys(book.entries).length }
  })
}
