import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { isRecord, isUuid } from '../../src/shared/guards'
import { pluginKey, samePluginSource } from '../../src/shared/plugins/install'
import type { PluginSource } from '../../src/shared/plugins/manifest'
import { verifyStored } from '../../src/main/plugins/lifecycle'
import { PluginStore } from '../../src/main/store/plugins'
import { convert, type Access } from './convert'

export type Source = PluginSource
export type ImportReport = {
  backup: string
  staged: string
  source: Source
  originalProfileHash: string
  stagedHash: string
  approvalHash: string
  accounts: {
    workspace: string
    account: string
    origins: number
    edits: number
    destinations: string
    status: 'new' | 'exact' | 'conflict'
  }[]
  inserted: number
  conflicts: number
}

function fingerprint(file: string) {
  const hash = createHash('sha256')
  const fd = openSync(file, 'r')
  const block = Buffer.alloc(256 * 1024)
  try {
    let count
    while ((count = readSync(fd, block))) hash.update(block.subarray(0, count))
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

function profile(input: string) {
  const root = realpathSync(input)
  const live = [join(homedir(), 'Library/Application Support/Orbit/Data'), process.env.ORBIT_HOME]
  if (root !== resolve(input) || live.some((dir) => dir && root === resolve(dir)))
    throw new Error('Refusing live or linked profile')
  const file = join(root, 'orbit.db')
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.())
    throw new Error('Expected an independent owned database')
  if (['-wal', '-shm', '-journal'].some((suffix) => existsSync(file + suffix)))
    throw new Error('A closed, checkpointed copy is required')
  return file
}

function approval(staged: string) {
  const marker = join(staged, '.orbit-migration.json')
  const folder = lstatSync(staged),
    file = lstatSync(marker)
  if (
    !file.isFile() ||
    file.nlink !== 1 ||
    file.size > 1048576 ||
    file.uid !== process.getuid?.() ||
    folder.uid !== file.uid ||
    folder.mode & 0o077
  )
    throw new Error('Expected a private, approved staging directory')
  const value = JSON.parse(readFileSync(marker, 'utf8'))
  const { source, accessibleProjects = {} } = value
  if (
    !source ||
    source.pluginId !== 'linear-for-orbit' ||
    ![source.repositoryId, source.ownerId].every((id) => typeof id === 'string' && /^[1-9]\d*$/.test(id)) ||
    !isRecord(accessibleProjects) ||
    !Object.values(accessibleProjects).every((ids) => Array.isArray(ids) && ids.every(isUuid))
  )
    throw new Error('Invalid migration approval')
  return { source: source as Source, access: accessibleProjects as Access, approvalHash: fingerprint(marker) }
}

function checkSchema(db: DatabaseSync) {
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('Inconsistent database')
  }
}

function nativeFingerprint(db: DatabaseSync) {
  const hash = createHash('sha256')
  for (const query of [
    'SELECT id,provider,native_ref,started_at FROM runs ORDER BY id',
    'SELECT * FROM linear_tickets ORDER BY id',
    'SELECT * FROM session_tickets ORDER BY rowid',
    "SELECT key,value FROM settings WHERE key LIKE 'linear.%' ORDER BY key",
  ]) {
    hash.update(query)
    for (const row of db.prepare(query).iterate()) hash.update(JSON.stringify(row))
  }
  return hash.digest('hex')
}

async function compare(
  db: DatabaseSync,
  staged: string,
  source: Source,
  access: Access,
  expected: ReturnType<typeof convert>,
  native: string,
) {
  const id = source.pluginId,
    key = pluginKey(source)
  checkSchema(db)
  if (
    db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('plugin_records','plugin_origins')")
      .get()
  ) {
    throw new Error('Unexpected plugin storage triggers')
  }
  if (db.prepare('SELECT 1 FROM plugin_erased WHERE source=?').get(key))
    throw new Error('Previously erased plugin data cannot be imported')
  for (const table of ['linear_session_links', 'linear_card_links']) {
    if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table, 'project_id')) {
      throw new Error('Staged copy needs the current Orbit schema')
    }
  }
  const store = new PluginStore(db, join(staged, 'plugins'))
  const installation = store.list().find((item) => item.active.source.pluginId === id)
  if (
    !installation ||
    installation.enabled !== false ||
    installation.working !== true ||
    !samePluginSource(source, installation.active.source) ||
    installation.active.manifest.id !== id ||
    !(await verifyStored(store, installation.active)).projects
  )
    throw new Error('A verified, consented and disabled Linear plugin is required')
  if (native !== nativeFingerprint(db) || !isDeepStrictEqual(convert(db, key, access), expected)) {
    throw new Error('Staged copy differs from the backup in native records or destinations')
  }
  const existing = db.prepare('SELECT * FROM plugin_records WHERE plugin_id=? OR source=?').all(id, key)
  const origins = db.prepare('SELECT * FROM plugin_origins WHERE plugin_id=? OR source=?').all(id, key)
  const installed = new Set(origins.map((row) => row.run_id))
  const expectedOrigins = new Set(expected.flatMap((scope) => scope.origins.map((row) => row.run_id)))
  if (
    origins.some((row) => row.source !== key || row.plugin_id !== id || !expectedOrigins.has(String(row.run_id))) ||
    existing.some(
      (row) =>
        row.source !== key ||
        row.plugin_id !== id ||
        !expected.some((scope) => scope.workspace === row.workspace && scope.account === row.account),
    )
  ) {
    throw new Error('Conflicting plugin scope or origin')
  }
  return expected.map(({ workspace, account, origins, edits, payload }) => {
    const prior = existing.find((row) => row.workspace === workspace && row.account === account)
    const exact =
      prior && prior.revision === 1 && prior.payload === payload && origins.every((row) => installed.has(row.run_id))
    // Once imported, a missing account or origin is a deletion, never permission to reconstruct it.
    const status = exact ? 'exact' : existing.length || installed.size ? 'conflict' : 'new'
    const destinations = createHash('sha256')
      .update(JSON.stringify([origins, payload]))
      .digest('hex')
    return { workspace, account, origins: origins.length, edits, destinations, status } as const
  })
}

async function inspect(
  backup: string,
  staged: string,
  selected?: Source,
  apply?: { report: ImportReport; beforeCommit?: () => void },
): Promise<ImportReport> {
  const original = profile(backup),
    target = profile(staged)
  if (
    backup === staged ||
    lstatSync(original).ino === lstatSync(target).ino ||
    backup.startsWith(staged + sep) ||
    staged.startsWith(backup + sep)
  )
    throw new Error('Choose two distinct, independent copies')
  const check = spawnSync('/usr/sbin/lsof', ['-t', original, target], { encoding: 'utf8' })
  if (check.status !== 1 || check.stdout || check.stderr) throw new Error('Database is open or could not be checked')
  const { source, access, approvalHash } = approval(staged)
  if (selected && !samePluginSource(source, selected)) throw new Error('Wrong approved source')
  const originalProfileHash = fingerprint(original),
    stagedHash = fingerprint(target)
  const readOnly = (path: string) => new DatabaseSync(pathToFileURL(path).href + '?immutable=1', { readOnly: true })
  const from = readOnly(original)
  try {
    checkSchema(from)
    const key = pluginKey(source)
    const expected = convert(from, key, access),
      native = nativeFingerprint(from)
    const db = apply ? new DatabaseSync(target) : readOnly(target)
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
      if (apply) db.exec('BEGIN EXCLUSIVE')
      const accounts = await compare(db, staged, source, access, expected, native)
      const report = {
        backup,
        staged,
        source,
        originalProfileHash,
        stagedHash,
        approvalHash,
        accounts,
        conflicts: accounts.filter((row) => row.status === 'conflict').length,
        inserted: 0,
      }
      if (!apply) return report
      if (!isDeepStrictEqual(report, apply.report)) throw new Error('Migration inputs changed since review')
      if (report.conflicts) throw new Error('Migration conflict with newer records')
      const record = db.prepare(
        'INSERT INTO plugin_records(plugin_id,source,workspace,account,revision,payload) VALUES(?,?,?,?,1,?)',
      )
      const origin = db.prepare('INSERT INTO plugin_origins(plugin_id,source,run_id) VALUES(?,?,?)')
      for (const [index, scope] of expected.entries()) {
        if (accounts[index]!.status === 'exact') continue
        record.run(source.pluginId, key, scope.workspace, scope.account, scope.payload)
        report.inserted++
        for (const receipt of scope.origins) {
          origin.run(source.pluginId, key, receipt.run_id)
          report.inserted++
        }
      }
      const after = await compare(db, staged, source, access, expected, native)
      if (
        after.some((row) => row.status !== 'exact') ||
        originalProfileHash !== fingerprint(original) ||
        approvalHash !== approval(staged).approvalHash
      )
        throw new Error('Migration verification failed')
      apply.beforeCommit?.()
      db.exec('COMMIT')
      return { ...report, accounts: after }
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK')
      db.close()
    }
  } finally {
    from.close()
  }
}

export function planImport(backup: string, staged: string, source?: Source) {
  return inspect(resolve(backup), resolve(staged), source)
}
export function applyImport(report: ImportReport, beforeCommit?: () => void) {
  return inspect(report.backup, report.staged, report.source, { report, beforeCommit })
}
