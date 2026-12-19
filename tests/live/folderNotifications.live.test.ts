import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { SessionWatcher, WATCH_DEBOUNCE_MS } from '../../src/main/outside/watcher'
import { dbPath } from '../../src/main/paths'
import { openDb } from '../../src/main/store/db'
import { watchFiles } from '../../src/main/watchFiles'
import { watcherDeps } from '../main/outside/fakeSources'
import { waitUntil } from '../processes'

// Exercise native delivery end to end without the unit suite's stat-driven fixture or periodic scans.
it('receives a WAL replacement and scans after a nested transcript write through native folder watches', async () => {
  const home = realpathSync(process.env['ORBIT_HOME']!)
  const records = join(home, 'records')
  const project = join(records, 'project')
  const store = join(home, 'store')
  mkdirSync(project, { recursive: true })
  mkdirSync(store)
  const wal = join(store, 'test.db-wal')
  writeFileSync(wal, 'initial')
  const db = openDb(dbPath())
  const listClaude = vi.fn(async () => [])
  const changed = vi.fn()
  const watcher = new SessionWatcher(db, watcherDeps({
    folders: [{ provider: 'claude', dir: records }],
    listClaude,
    housekeeper: () => null,
    onChange: () => {},
  }))
  const stop = watchFiles([wal], changed)
  try {
    watcher.watchFolders()
    // A first write can precede native watch startup. Space further writes beyond the scan debounce.
    let next = 0
    let seq = 0
    await waitUntil(() => {
      if (performance.now() >= next) {
        if (!changed.mock.calls.length) {
          writeFileSync(join(store, 'next'), 'frame\n', { flush: true })
          renameSync(join(store, 'next'), wal)
        }
        if (!listClaude.mock.calls.length) writeFileSync(join(project, `session-${seq++}.jsonl`), '{}\n', { flush: true })
        next = performance.now() + 4 * WATCH_DEBOUNCE_MS
      }
      expect(changed).toHaveBeenCalled()
      expect(listClaude).toHaveBeenCalled()
    })
  } finally {
    stop()
    watcher.dispose()
    db.close()
  }
})
