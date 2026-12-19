import { readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isMissing } from '../fsErrors'
import { type GitPointer, readGitPointerAsync } from '../git/pointer'
import { belowWorktree, isProtectedFolder } from '../protectedPaths'

/** Only cross a protected agent directory for a checkout registered by the parent's repository.
 * Both paths have already been resolved. A copied .git file doesn't make a second checkout. */
export async function isChildWorktree(parent: string, parts: string[]): Promise<boolean> {
  const inside = belowWorktree(parts)
  if (inside === parts || isProtectedFolder(inside)) return false
  // inside starts with the checkout name, followed by any requested subdirectory.
  const checkout = join(parent, ...parts.slice(0, parts.length - inside.length + 1))
  const [repo, tree] = await Promise.all([readGitPointerAsync(parent), readGitPointerAsync(checkout)])
  if (repo.refused || !repo.pointer || tree.refused || !tree.pointer?.linked) return false
  const { root, commonDir, gitDir } = tree.pointer
  if (root !== checkout || commonDir !== repo.pointer.commonDir) return false
  const [backlink, parentCommon, childCommon] = await Promise.all([
    readFile(join(gitDir, 'gitdir'), 'utf8').catch(() => null),
    effectiveCommon(repo.pointer),
    effectiveCommon(tree.pointer),
  ])
  return !!parentCommon && parentCommon === childCommon && !!backlink && resolve(gitDir, backlink.trimEnd()) === join(root, '.git')
}

// A worktree's commondir can redirect Git away from the repository its metadata path suggests.
async function effectiveCommon({ gitDir, linked }: GitPointer) {
  const common = await readCommon(gitDir)
  if (common === null && !linked) return realpath(gitDir).catch(() => null)
  return common ? realpath(resolve(gitDir, common)).catch(() => null) : null
}

function readCommon(gitDir: string) {
  return readFile(join(gitDir, 'commondir'), 'utf8').then((text) => text.trim(), (err: unknown) =>
    isMissing(err) ? null : (err as NodeJS.ErrnoException).code === 'EISDIR' ? '' : undefined,
  )
}

/** Refuses a confirmed broken worktree. Ordinary folders and unreadable metadata are inconclusive. */
export async function checkWorktree(folder: string): Promise<void> {
  const read = await readGitPointerAsync(await realpath(folder).catch(() => folder))
  if (read.refused || !read.pointer) return
  const { root, gitDir, linked } = read.pointer
  const common = await readCommon(gitDir)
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
