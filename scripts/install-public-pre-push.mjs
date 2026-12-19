import { execFileSync } from 'node:child_process'
import { copyFileSync, linkSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

try {
  const git = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' })
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trimEnd()
  if (common !== git(['rev-parse', '--absolute-git-dir']).trimEnd() || git(['rev-parse', '--is-bare-repository']).trim() !== 'false') {
    throw new Error('Run the installer from the primary checkout.')
  }
  for (const field of git(['worktree', 'list', '--porcelain', '-z']).split('\0')) {
    if (!field.startsWith('worktree ')) continue
    try {
      git(['-C', field.slice('worktree '.length), 'config', '--get-all', 'core.hooksPath'])
    } catch (error) {
      if (error.status === 1) continue // No configured path in this checkout.
      throw error
    }
    throw new Error('A checkout configures core.hooksPath. Resolve it before installing the shared hook.')
  }

  const hooks = join(common, 'hooks')
  if (lstatSync(hooks, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error('Refusing to install into a symlinked hooks directory.')
  }
  const hook = join(hooks, 'pre-push')
  const bundle = join(hooks, 'orbit-public-pre-push')
  if (lstatSync(hook, { throwIfNoEntry: false }) || lstatSync(bundle, { throwIfNoEntry: false })) {
    throw new Error('A pre-push hook or Orbit hook bundle already exists. Inspect it before installing.')
  }
  mkdirSync(hooks, { recursive: true })
  mkdirSync(bundle)
  try {
    for (const file of ['publicPrePush.mjs', 'publicPrivacy.mjs']) {
      copyFileSync(new URL(file, import.meta.url), join(bundle, file))
    }
    const launcher = join(bundle, 'pre-push')
    writeFileSync(launcher, '#!/bin/sh\nexec node "$(dirname "$0")/orbit-public-pre-push/publicPrePush.mjs" "$@"\n', { mode: 0o755 })
    linkSync(launcher, hook) // Publish the complete hook atomically, without replacing any existing hook.
  } catch (error) {
    rmSync(bundle, { recursive: true, force: true })
    throw error
  }
  console.log('Installed the shared Orbit public mirror pre-push hook.')
} catch (error) {
  console.error(`Orbit hook installer: ${error.message}`)
  process.exitCode = 1
}
