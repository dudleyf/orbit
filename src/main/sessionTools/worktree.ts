import { readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isMissing } from '../fsErrors'
import { readGitPointerAsync } from '../git/pointer'

/** Refuses a confirmed broken worktree. Ordinary folders and unreadable metadata are inconclusive. */
export async function checkWorktree(folder: string): Promise<void> {
  const read = await readGitPointerAsync(await realpath(folder).catch(() => folder))
  if (read.refused || !read.pointer) return
  const { root, gitDir, linked } = read.pointer
  const common = await readFile(join(gitDir, 'commondir'), 'utf8').then((text) => text.trim(), (err: unknown) =>
    isMissing(err) ? null : (err as NodeJS.ErrnoException).code === 'EISDIR' ? '' : undefined,
  )
  if (common === undefined || (common === null && !linked)) return
  if (common && !common.includes('\0')) {
    const ready = await Promise.all([
      stat(join(gitDir, 'HEAD')).then((info) => info.isFile(), missingOrUnknown),
      stat(join(resolve(gitDir, common), 'objects')).then((info) => info.isDirectory(), missingOrUnknown),
    ])
    if (!ready.includes(false)) return
  }
  throw new Error(`Git metadata is missing or invalid for worktree ${root}. Repair the worktree or choose an existing checkout before starting the task.`)
}

const missingOrUnknown = (err: unknown): boolean | undefined => isMissing(err) ? false : undefined
