import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, renameSync } from 'node:fs'
import { realpath, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { sessionRefKey } from '../../shared/board'
import { errorMessage } from '../../shared/errors'
import { isActive, runWorking } from '../../shared/status'
import { isScratchName } from '../../shared/thread'
import type { Run } from '../../shared/types'
import { isInside, orbitHome, scratchRoot } from '../paths'
import { serialByKey } from '../serial'
import { newScratchFolder } from '../sessions'
import { stmt } from '../store/db'
import { getRun, lastMessageSeq, openDelivery } from '../store/runs'
import { taskExtraFolderDefaults } from '../store/taskGroups'
import { copyTransfer } from './transfer'

interface Workspace {
  folder: string
  identity: string
}

export function inputPaths(raw: unknown): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.some((p) => typeof p !== 'string' || !p)) throw new Error('inputs must be a list of relative paths')
  return raw
}

// Trust the configured data root, never a link substituted for a directory below it.
function storage(name: string): string {
  const folder = join(realpathSync(orbitHome()), name)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (realpathSync(folder) !== folder) throw new Error('Orbit storage cannot be a symbolic link')
  return folder
}

function identity(folder: string): string {
  const info = lstatSync(folder, { bigint: true })
  if (!info.isDirectory() || realpathSync(folder) !== folder) throw new Error('Scratch folder was replaced')
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`
}

export function verifyWorkspace(work: Workspace, run?: Run): void {
  if (run && (run.folder !== work.folder || run.extraFolders.length || run.extraFoldersError)) {
    throw new Error('The Scratch session’s folders changed. Ask the user to reply to it in Orbit.')
  }
  if (dirname(work.folder) !== join(realpathSync(orbitHome()), basename(scratchRoot())) ||
      !isScratchName(basename(work.folder)) || identity(work.folder) !== work.identity) {
    throw new Error('Scratch folder was replaced')
  }
}

export function workspaceFor(db: DatabaseSync, parent: Run, child: Run): Workspace | undefined {
  if (!parent.nativeRef || !isScratchName(basename(child.folder))) return
  return stmt(db, 'SELECT folder, identity FROM side_workspaces WHERE run_id = ? AND parent_key = ? AND folder = ?')
    .get(child.id, sessionRefKey(parent.provider, parent.nativeRef), child.folder) as Workspace | undefined
}

function instructions(prompt: string, inputs: string | null): string {
  return `${prompt}\n\nOrbit Scratch workspace. ` +
    (inputs ? `Your new source copies are in ${inputs}/ with their original relative paths. ` : '') +
    'Work here. Put only the complete current deliverables in output/ (regular files, no links or secrets). Orbit returns a copy to the parent with your reply. Include any published URLs in your answer.'
}

/** Prepare before launching. The run row takes ownership only once the launch is committed. */
export async function prepareScratch(parent: Run, prompt: string, paths: string[]) {
  const folder = newScratchFolder(storage(basename(scratchRoot())))
  const work = { folder, identity: identity(folder) }
  let owned = false
  const discard = async () => {
    if (owned) return
    verifyWorkspace(work)
    await rm(folder, { recursive: true, force: true })
  }
  try {
    mkdirSync(join(folder, 'output'), { mode: 0o700 })
    if (paths.length) {
      const inputs = join(folder, 'inputs')
      mkdirSync(inputs, { mode: 0o700 })
      await copyTransfer(await realpath(parent.folder), paths, inputs)
    }
    return {
      folder, text: instructions(prompt, paths.length ? 'inputs' : null), discard,
      claim(db: DatabaseSync, run: Run) {
        verifyWorkspace(work, run)
        stmt(db, 'INSERT INTO side_workspaces(run_id, parent_key, folder, identity) VALUES (?, ?, ?, ?)')
          .run(run.id, sessionRefKey(parent.provider, parent.nativeRef!), folder, work.identity)
        owned = true
      },
    }
  } catch (err) {
    await discard()
    throw err
  }
}

// Hold new inputs outside the child's folder until its provider is about to write the message.
// A refusal before dispatch leaves no files there. After dispatch delivery may be uncertain.
export async function revision(work: Workspace, parent: Run, prompt: string, paths: string[]) {
  if (!paths.length) return { text: instructions(prompt, null) }
  const name = `inputs-${randomUUID()}`
  const batch = join(dirname(work.folder), name)
  const destination = join(work.folder, name)
  mkdirSync(batch, { mode: 0o700 })
  let delivered = false
  try {
    await copyTransfer(await realpath(parent.folder), paths, batch)
    return {
      text: instructions(prompt, name) + ' If that new folder is still arriving, wait for it before reading.',
      deliver() {
        verifyWorkspace(work)
        renameSync(batch, destination)
        delivered = true
      },
      async discard() {
        if (!delivered) await rm(batch, { recursive: true, force: true })
      },
    }
  } catch (err) {
    await rm(batch, { recursive: true, force: true })
    throw err
  }
}

const snapshot = serialByKey<string>()

export interface ScratchResult {
  seq: number
  text: string
}

/** A wait and a list may see the same finished turn. Copy once, outside the child's writable workspace. */
export async function scratchResult(db: DatabaseSync, parent: Run, child: Run): Promise<ScratchResult | undefined> {
  if (child.status !== 'completed' && child.status !== 'idle') return
  const work = workspaceFor(db, parent, child)
  if (!work || openDelivery(db, child.id)) return
  const seq = lastMessageSeq(db, child.id)
  if (seq === null) return
  try {
    const text = await snapshot(child.id, async () => {
      const saved = stmt(db, 'SELECT folder, files FROM side_results WHERE run_id = ? AND message_seq = ?')
        .get(child.id, seq) as { folder: string; files: string } | undefined
      if (saved) return describe(saved.folder, JSON.parse(saved.files))
      verifyWorkspace(work)
      const folder = join(storage('results'), randomUUID())
      mkdirSync(folder, { mode: 0o700 })
      try {
        const files = await copyTransfer(work.folder, ['output'], folder)
        if (!lstatSync(join(folder, 'output')).isDirectory()) throw new Error('output/ must be a folder')
        verifyWorkspace(work)
        const current = getRun(db, child.id)
        if (!current || isActive(current.status) || lastMessageSeq(db, child.id) !== seq) throw new Error('Another turn started. Wait for it to finish.')
        stmt(db, 'INSERT INTO side_results(run_id, message_seq, folder, files) VALUES (?, ?, ?, ?)').run(child.id, seq, folder, JSON.stringify(files))
        return describe(folder, files)
      } catch (err) {
        await rm(folder, { recursive: true, force: true })
        throw err
      }
    })
    return { seq, text }
  } catch (err) {
    return { seq, text: `Orbit could not collect Scratch output: ${errorMessage(err)}` }
  }
}

function describe(folder: string, files: string[]): string {
  if (!files.length) return 'No files returned in output/.'
  return `Scratch results in ${join(folder, 'output')} (use these copies):\n${files.slice(0, 20).map((f) => join(folder, f)).join('\n')}` +
    (files.length > 20 ? `\n… ${files.length - 20} more files in that folder` : '')
}

// A session can explicitly reuse a Scratch directory, including as an extra folder.
function reused(db: DatabaseSync, id: string, folder: string): boolean {
  if (taskExtraFolderDefaults(db).some((path) => isInside(folder, path))) return true
  return !!stmt(db, `WITH paths(path) AS (
    SELECT folder FROM runs WHERE id != ?
    UNION ALL SELECT folder FROM external_sessions WHERE run_id IS NOT ?
    UNION ALL SELECT folder FROM task_groups
    UNION ALL SELECT value FROM runs, json_each(runs.extra_folders)
    UNION ALL SELECT value FROM task_groups, json_each(task_groups.extra_folders)
  ) SELECT 1 FROM paths WHERE path = ? OR instr(path, ? || '/') = 1 LIMIT 1`).get(id, id, folder, folder)
}

/** Retire only collected work or a failed launch with no provider session. Never touch uncertain deliveries. */
export async function retireScratch(db: DatabaseSync, cutoff: number, stopped: () => boolean): Promise<void> {
  const eligible = `SELECT w.* FROM side_workspaces w JOIN runs r ON r.id = w.run_id
    WHERE r.done_at < ? AND r.last_event_at < ? AND w.retired = 0 AND w.pinned = 0 AND r.folder = w.folder
    AND ((r.status = 'failed' AND r.native_ref IS NULL) OR r.status IN ('idle','completed'))`
  for (const row of stmt(db, eligible).all(cutoff, cutoff)) {
    if (stopped()) return
    const id = String(row.run_id)
    const work = { folder: String(row.folder), identity: String(row.identity) }
    const current = getRun(db, id)
    if (!current || current.stopping || current.stopUnfinished || runWorking(current, Date.now())) continue
    if (!stmt(db, eligible + ' AND r.id = ?').get(cutoff, cutoff, id)) continue
    if (openDelivery(db, id) || reused(db, id, work.folder)) continue
    if (current.status !== 'failed' && !stmt(db, 'SELECT 1 FROM side_results WHERE run_id = ? AND message_seq = ?').get(id, lastMessageSeq(db, id))) continue
    try {
      verifyWorkspace(work)
      const trash = join(dirname(work.folder), `expired-${randomUUID()}`)
      renameSync(work.folder, trash)
      stmt(db, 'UPDATE side_workspaces SET retired = 1 WHERE run_id = ?').run(id)
      await rm(trash, { recursive: true, force: true })
    } catch {
      // Missing, changed, or in use. Never follow a replacement or remove a different session's folder.
    }
  }
}
