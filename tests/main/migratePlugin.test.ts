// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { pluginKey } from '../../src/shared/plugins/install'
import { PROJECT_GRANTS } from '../../src/shared/plugins/manifest'
import { digestOf } from '../../src/main/plugins/github'
import { publicRef } from '../../src/main/plugins/cards'
import { PluginStore } from '../../src/main/store/plugins'
import { sampleFiles, zipFiles } from './plugins/releaseFixture'
import { applyImport, planImport } from '../../tools/migrate/compare'

const source = { pluginId: 'linear-for-orbit', repositoryId: '11', ownerId: '22' }
const uuid = (n: number) => 'aaaaaaaa-bbbb-cccc-dddd-' + String(n).padStart(12, '0')
const [ws, user, peer, project, other, issue, related, run, request] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(uuid)
const base = 'linear.' + ws + '.' + user
let root: string, backup: string, staged: string
const file = (dir: string) => join(dir, 'orbit.db')
const hash = (dir: string) => digestOf(readFileSync(file(dir)))
function open(dir: string, fn: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(file(dir))
  try {
    fn(db)
  } finally {
    db.close()
  }
}

function prepare(legacy = false, empty = false) {
  const schema = readFileSync('src/main/store/schema.sql', 'utf8')
  open(backup, (db) => {
    db.exec(schema)
    if (legacy)
      db.exec(`
      DROP TABLE plugin_origins;
      DROP TABLE linear_session_links;
      DROP TABLE linear_card_links;
      CREATE TABLE linear_session_links(run_id TEXT PRIMARY KEY,request_id TEXT,workspace_id TEXT,user_id TEXT,issue_id TEXT);
      CREATE TABLE linear_card_links(card_key TEXT,workspace_id TEXT,user_id TEXT,primary_id TEXT,related_ids TEXT,source TEXT,started_at INTEGER,revision INTEGER);`)
    if (empty) return
    db.prepare(
      "INSERT INTO runs(id,provider,native_ref,instruction,status,started_at) VALUES(?,'claude','alias','test','completed',4)",
    ).run(run)
    db.prepare(
      'INSERT INTO linear_session_links(run_id,request_id,workspace_id,user_id,issue_id) VALUES(?,?,?,?,?)',
    ).run(run, request, ws, user, issue)
    db.prepare(
      "INSERT INTO linear_card_links(card_key,workspace_id,user_id,primary_id,related_ids,source,started_at,revision) VALUES(?,?,?, ?,?, 'manual',5,7)",
    ).run('run:' + run, ws, user, issue, JSON.stringify([related]))
    if (!legacy)
      db.prepare("INSERT INTO linear_card_links VALUES('codex:other',?,?,NULL,?, '[]','manual',6,8)").run(
        ws,
        peer,
        project,
      )
    db.prepare("INSERT INTO linear_tickets(id,title,status) VALUES('FIX-594','native','Todo')").run()
    const setting = db.prepare('INSERT INTO settings VALUES(?,?)')
    setting.run('linear.folder', '/native/folder')
    setting.run('draft', 'unchanged')
    setting.run(base + '.project', project)
    if (!legacy)
      setting.run(base + '.stack', JSON.stringify({ pins: [other, project], includeActive: false, all: true }))
    setting.run(base + '.mine', 'true')
    setting.run(base + '.working', 'true')
    setting.run(
      base + '.' + project + '.view',
      JSON.stringify({ open: false, all: true, projectSessionsOpen: false, folds: { [issue]: false } }),
    )
    setting.run(
      base + '.stackScroll',
      JSON.stringify({ cardKey: 'run:' + run, projectId: project, issueId: related, top: 14, offset: 5 }),
    )
    setting.run('linear.' + ws + '.' + peer + '.stack', '{"pins":[]}')
    setting.run('linear.' + ws + '.' + peer + '.project', project)
  })
  copyFileSync(file(backup), file(staged))
  open(staged, (db) => {
    if (legacy)
      db.exec(
        'ALTER TABLE linear_session_links ADD COLUMN project_id TEXT; ALTER TABLE linear_card_links ADD COLUMN project_id TEXT;',
      )
    db.exec(schema)
    const store = new PluginStore(db, join(staged, 'plugins'))
    const files = sampleFiles('1.0.0', { id: source.pluginId, grants: PROJECT_GRANTS, orbitApi: '^1.1.0' })
    const archive = zipFiles(files)
    const digest = digestOf(archive)
    store.stage(digest, archive)
    store.save({
      enabled: false,
      working: true,
      previous: null,
      active: {
        manifest: JSON.parse(files['manifest.json']),
        source,
        digest,
        tag: 'v1.0.0',
        publisher: 'fixture',
        repository: 'fixture/linear',
        url: 'https://github.com/fixture/linear/releases/tag/v1.0.0',
      },
    })
  })
  writeFileSync(
    join(staged, '.orbit-migration.json'),
    JSON.stringify({ source, accessibleProjects: { [base]: [project] } }),
  )
}
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'offline-orbit-'))
  backup = join(root, 'backup')
  staged = join(root, 'staged')
  for (const dir of [backup, staged]) mkdirSync(dir, { mode: 0o700 })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
const plan = () => planImport(backup, staged, source)

it.each([true, false])(
  'maps legacy=%s, preserves empty stacks and refuses to reverse a newer unlink',
  async (legacy) => {
    prepare(legacy)
    const original = hash(backup),
      before = hash(staged)
    const report = await plan()
    expect(hash(staged)).toBe(before)
    expect(report.conflicts).toBe(0)
    expect((await applyImport(report)).inserted).toBe(3)
    expect((await applyImport(await plan())).inserted).toBe(0)
    open(staged, (db) => {
      const payload = (id: string) =>
        JSON.parse(String(db.prepare('SELECT payload FROM plugin_records WHERE account=?').get(id)?.payload))
      const first = payload(user)
      expect(first.preferences).toMatchObject({
        pins: legacy ? [project] : [other, project],
        includeActive: legacy,
        all: true,
        filters: { mine: true, working: true },
        folds: { [project]: { project: false, direct: false, [issue]: false } },
      })
      expect(payload(peer).preferences.pins).toEqual([])
      if (!legacy)
        expect(payload(peer).book.entries[publicRef(pluginKey(source), 'codex:other')]).toMatchObject({
          primary: null,
          directProjectId: project,
          revision: 8,
        })
      const ref = publicRef(pluginKey(source), 'claude:alias')
      expect(first.anchor).toMatchObject({ ref, related: true, top: 14, offset: 5 })
      expect(first.book.entries[ref]).toEqual({
        primary: issue,
        related: [related],
        directProjectId: null,
        source: 'manual',
        order: 5,
        revision: 7,
      })
      expect(
        db.prepare('SELECT request_id FROM plugin_origins JOIN linear_session_links USING(run_id)').get()?.request_id,
      ).toBe(request)
      expect(db.prepare('SELECT title FROM linear_tickets').get()?.title).toBe('native')
      expect(db.prepare("SELECT value FROM settings WHERE key='linear.folder'").get()?.value).toBe('/native/folder')
      first.book.entries[ref].primary = null
      first.book.entries[ref].related = []
      db.prepare('UPDATE plugin_records SET revision=2, payload=? WHERE account=?').run(JSON.stringify(first), user)
    })
    const retry = await plan()
    expect(retry.conflicts).toBe(1)
    await expect(applyImport(retry)).rejects.toThrow(/conflict/i)
    expect(hash(backup)).toBe(original)
  },
)

it('does nothing on clean profiles and rejects erased sources', async () => {
  prepare(false, true)
  expect((await applyImport(await plan())).inserted).toBe(0)
  open(staged, (db) => {
    db.prepare('INSERT INTO plugin_erased VALUES(?)').run(pluginKey(source))
  })
  await expect(plan()).rejects.toThrow(/erased/i)
})

it('rejects live, ambiguous, changed and enabled profiles', async () => {
  prepare()
  await expect(planImport(backup, backup, source)).rejects.toThrow()
  const db = new DatabaseSync(file(staged))
  try {
    await expect(plan()).rejects.toThrow(/open|closed/)
  } finally {
    db.close()
  }
  const report = await plan()
  open(staged, (db) => db.exec("UPDATE settings SET value='new' WHERE key='draft'"))
  await expect(applyImport(report)).rejects.toThrow(/changed/)
  open(staged, (db) => db.exec("UPDATE plugin_installations SET state=json_set(state,'$.enabled',json('true'))"))
  await expect(plan()).rejects.toThrow(/disabled/)
})

it('rolls back an interruption before commit and treats a postcommit retry as a no-op', async () => {
  prepare()
  const report = await plan()
  await expect(
    applyImport(report, () => {
      throw new Error('interrupted')
    }),
  ).rejects.toThrow('interrupted')
  open(staged, (db) => {
    for (const table of ['plugin_origins', 'plugin_records'])
      expect(db.prepare('SELECT 1 FROM ' + table).get()).toBeUndefined()
  })
  expect((await applyImport(await plan())).inserted).toBe(3)
  expect((await applyImport(await plan())).inserted).toBe(0)
})
it('keeps issue and project fallbacks for missing anchors and never inherits an inaccessible project', async () => {
  prepare(true)
  writeFileSync(join(staged, '.orbit-migration.json'), JSON.stringify({ source }))
  for (const dir of [backup, staged])
    open(dir, (db) => {
      db.prepare('UPDATE settings SET value=? WHERE key=?').run(
        JSON.stringify({
          cardKey: 'claude:missing',
          projectId: project,
          issueId: issue,
          top: -20,
          offset: 1,
        }),
        base + '.stackScroll',
      )
    })
  await applyImport(await plan())
  open(staged, (db) => {
    const { preferences, anchor } = JSON.parse(
      String(db.prepare('SELECT payload FROM plugin_records WHERE account=?').get(user)?.payload),
    )
    expect(preferences.pins).toEqual([])
    expect(anchor).toEqual({
      ref: publicRef(pluginKey(source), 'claude:missing'),
      projectId: project,
      issueId: issue,
      top: 0,
      offset: 1,
    })
  })
})

it('checks disabled consent against the archive and rejects journal sidecars', async () => {
  prepare()
  writeFileSync(file(staged) + '-wal', 'unfinished')
  await expect(plan()).rejects.toThrow(/closed/)
  rmSync(file(staged) + '-wal')
  open(staged, (db) => {
    const installation = new PluginStore(db, join(staged, 'plugins')).list()[0]!
    writeFileSync(join(staged, 'plugins', installation.active.digest + '.zip'), 'changed')
  })
  await expect(plan()).rejects.toThrow(/SHA-256/)
})

it('runs the offline CLI on a closed WAL-mode database without writing during review', () => {
  prepare()
  open(staged, (db) => db.exec('PRAGMA journal_mode=WAL'))
  const before = hash(staged)
  const run = (mode: string) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--experimental-transform-types',
          '--no-warnings',
          '--import',
          './scripts/ts-resolve.mjs',
          'tools/migrate/cli.ts',
          mode,
          backup,
          staged,
        ],
        { encoding: 'utf8' },
      ),
    )
  expect(run('--dry-run')).toMatchObject({ conflicts: 0, inserted: 0 })
  expect(hash(staged)).toBe(before)
  expect(run('--apply')).toMatchObject({ conflicts: 0, inserted: 3 })
  expect(run('--apply')).toMatchObject({ conflicts: 0, inserted: 0 })
})
