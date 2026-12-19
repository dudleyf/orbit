// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { executable } from '../fixtures/nodeLauncher'
import { run } from './run'

const scripts = resolve(__dirname, '../../scripts')
const privateMarker = 'sample-private-marker'
const scanner = executable('gitleaks', '#!/bin/sh\nif grep -q scanner-fixture-marker; then exit 1; fi\n')
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function fixture() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'orbit-hook-')))
  dirs.push(tmp)
  const root = join(tmp, 'primary checkout')
  const linked = join(tmp, 'linked checkout')
  const remote = join(tmp, 'remote.git')
  const bin = join(tmp, 'bin')
  mkdirSync(bin)
  symlinkSync(process.execPath, join(bin, 'node'))
  const env = { ...process.env, PATH: `${dirname(scanner)}:${bin}:/usr/bin:/bin`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  const command = (cwd: string, args: string[], overrides: NodeJS.ProcessEnv = {}) => run('git', args, { cwd, env: { ...env, ...overrides } })
  const git = async (...args: string[]) => {
    const result = await command(tmp, args)
    if (result.status !== 0) throw new Error(result.stderr)
    return result.stdout.trim()
  }
  const local = (...args: string[]) => git('-C', root, ...args)
  const bare = (...args: string[]) => git('--git-dir', remote, ...args)
  await git('init', '-q', '-b', 'main', root)
  await git('init', '-q', '--bare', '-b', 'main', remote)
  await local('config', 'user.name', 'Example Author')
  await local('config', 'user.email', 'author@example.invalid')
  await local('remote', 'add', 'origin', remote)
  writeFileSync(join(root, 'demo.txt'), 'initial\n')
  await local('add', 'demo.txt')
  await local('commit', '-qm', 'Local initial commit')
  const base = await local('commit-tree', 'main^{tree}', '-m', 'Public initial commit')
  await local('push', '-q', 'origin', `${base}:refs/heads/main`)
  const policyPath = join(root, '.git', 'orbit-public.json')
  writeFileSync(policyPath, JSON.stringify({ patterns: [privateMarker], reviewed: [], fixtureIds: [] }))
  const node = (cwd: string, file: string, ...args: string[]) => run(process.execPath, [join(scripts, file), ...args], { cwd, env })
  const install = (cwd = root) => node(cwd, 'install-public-pre-push.mjs')
  const mirrorCommit = (message: string, parent = base, tree = 'main^{tree}') => local('commit-tree', tree, '-p', parent, '-m', message)
  const push = (head: string, cwd = root, overrides: NodeJS.ProcessEnv = {}) => command(cwd, ['push', 'origin', `${head}:refs/heads/main`], overrides)
  return { root, linked, remote, bin, policyPath, base, local, bare, command, node, install, mirrorCommit, push }
}

it('uses the installed copies in linked worktrees and publishes multiple queued mirror snapshots', async () => {
  const f = await fixture()
  await f.local('worktree', 'add', '-qb', 'topic', f.linked)
  expect((await f.install(f.linked)).stderr).toContain('primary checkout')
  expect(await f.install()).toMatchObject({ status: 0 })

  // A different script checked out in the linked worktree cannot change the installed hook.
  mkdirSync(join(f.linked, 'scripts'))
  writeFileSync(join(f.linked, 'scripts', 'publicPrePush.mjs'), 'process.exit(0)\n')
  writeFileSync(join(f.linked, 'scripts', 'publicPrivacy.mjs'), 'export const publicationCheck = () => () => {}\n')
  const unsafe = await f.mirrorCommit(privateMarker)
  expect(await f.push(unsafe, f.linked)).toMatchObject({ status: 1, stderr: expect.stringContaining('Private content in public commit metadata') })
  expect(await f.bare('rev-parse', 'main')).toBe(f.base)
  expect((await run('git', ['--git-dir', f.remote, 'cat-file', '-e', unsafe])).status).toBe(1)

  await f.local('update-ref', 'refs/orbit/published', 'main')
  for (const step of ['first', 'second']) {
    writeFileSync(join(f.root, 'demo.txt'), `${step}\n`)
    await f.local('commit', '-qam', `Merge claude/${step}: Publish the ${step} example.`)
  }
  const retry = await f.node(f.root, 'worktree.mjs', 'publish', 'Refresh examples.')
  expect(retry).toMatchObject({ status: 0 })
  expect(await f.bare('log', '--reverse', '--format=%s', `${f.base}..main`)).toBe('Publish the first example.\nPublish the second example.')
  const next = await f.mirrorCommit('Third example', await f.bare('rev-parse', 'main'))
  expect(await f.push(next, f.linked)).toMatchObject({ status: 0 })
})

it('refuses private history, rewrites, ref creation, deletion, and a mixed push', async () => {
  const f = await fixture()
  expect(await f.install()).toMatchObject({ status: 0 })
  const candidate = await f.mirrorCommit('Safe example')
  const main = 'refs/heads/main'
  const reject = async (...args: string[]) => {
    expect(await f.command(f.root, ['push', 'origin', ...args])).toMatchObject({ status: 1, stderr: expect.stringContaining('Orbit public mirror pre-push') })
    expect(await f.bare('show-ref')).toBe(`${f.base} ${main}`)
  }
  await reject(`+main:${main}`)
  await reject(`+${await f.local('rev-parse', 'main')}:${main}`)
  const merge = await f.local('commit-tree', 'main^{tree}', '-p', f.base, '-p', 'main', '-m', 'Merge histories')
  await reject(`${merge}:${main}`)
  await reject(`:${main}`)
  await reject(`${candidate}:refs/heads/accidental`)
  await f.local('tag', '-am', 'Example tag', 'example', candidate)
  await reject('refs/tags/example')
  await reject(`${candidate}:${main}`, 'refs/tags/example')
  expect(await f.push(candidate)).toMatchObject({ status: 0 })
  const rewrite = await f.mirrorCommit('Public rewrite')
  expect(await f.command(f.root, ['push', '--force', 'origin', `${rewrite}:${main}`])).toMatchObject({ status: 1, stderr: expect.stringContaining('linear fast-forwards') })
  expect(await f.bare('show-ref')).toBe(`${candidate} ${main}`)
  await f.bare('update-ref', '-d', main)
  expect(await f.push(candidate)).toMatchObject({ status: 1, stderr: expect.stringContaining('existing origin/main') })
  expect(await f.bare('for-each-ref')).toBe('')
})

it('refuses a remote base that shares local history and refuses a second push destination', async () => {
  const f = await fixture()
  const local = await f.local('rev-parse', 'main')
  // Model an already-contaminated disposable remote before the guard is installed.
  await f.local('push', '-q', 'origin', `+${local}:refs/heads/main`)
  expect(await f.install()).toMatchObject({ status: 0 })
  const next = await f.mirrorCommit('Example', local)
  expect(await f.push(next)).toMatchObject({ status: 1, stderr: expect.stringContaining('shares history with local main') })
  await f.local('remote', 'add', 'other', f.remote)
  expect(await f.command(f.root, ['push', 'other', `${next}:refs/heads/main`])).toMatchObject({ status: 1, stderr: expect.stringContaining('Use origin') })
  await f.local('remote', 'set-url', '--push', 'origin', `file://${f.remote}`)
  expect(await f.push(next)).toMatchObject({ status: 1, stderr: expect.stringContaining('matching fetch and push URL') })
  expect(await f.bare('rev-parse', 'main')).toBe(local)
})

it('scans every outgoing snapshot, original commit metadata, and comments', async () => {
  const f = await fixture()
  expect(await f.install()).toMatchObject({ status: 0 })
  writeFileSync(join(f.root, 'demo.txt'), `# ${privateMarker}\n`)
  await f.local('add', 'demo.txt')
  const intermediate = await f.mirrorCommit('Intermediate example', f.base, await f.local('write-tree'))
  const cleaned = await f.mirrorCommit('Clean example', intermediate)
  expect(await f.push(cleaned)).toMatchObject({ status: 1, stderr: expect.stringContaining('Private content in demo.txt') })

  const commit = await f.command(f.root, ['commit-tree', 'main^{tree}', '-p', f.base, '-m', 'Clean message'], { GIT_COMMITTER_NAME: privateMarker })
  expect(commit.status).toBe(0)
  const original = commit.stdout.trim()
  await f.local('replace', original, await f.mirrorCommit('Replacement example'))
  const rejected = await f.push(original)
  expect(rejected).toMatchObject({ status: 1, stderr: expect.stringContaining('Private content in public commit metadata') })
  expect(rejected.stderr).not.toContain(privateMarker)
  expect(await f.bare('rev-parse', 'main')).toBe(f.base)
})

it('fails closed on a scanner finding, missing scanner, and absent or malformed policy', async () => {
  const f = await fixture()
  expect(await f.install()).toMatchObject({ status: 0 })
  writeFileSync(join(f.root, 'demo.txt'), '# scanner-fixture-marker\n')
  await f.local('add', 'demo.txt')
  const candidate = await f.mirrorCommit('Example', f.base, await f.local('write-tree'))
  expect(await f.push(candidate)).toMatchObject({ status: 1, stderr: expect.stringContaining('Gitleaks found a possible secret') })
  expect(await f.push(candidate, f.root, { PATH: `${f.bin}:/usr/bin:/bin` })).toMatchObject({ status: 1, stderr: expect.stringContaining('Gitleaks could not scan') })
  writeFileSync(f.policyPath, '{"patterns":[null],"reviewed":[],"fixtureIds":[]}')
  expect(await f.push(candidate)).toMatchObject({ status: 1, stderr: expect.stringContaining('Invalid private publication policy') })
  rmSync(f.policyPath)
  expect(await f.push(candidate)).toMatchObject({ status: 1, stderr: expect.stringContaining('Missing orbit-public.json') })
  expect(await f.bare('rev-parse', 'main')).toBe(f.base)
})

it('leaves existing hooks and custom worktree hook paths alone', async () => {
  const f = await fixture()
  await f.local('worktree', 'add', '-qb', 'topic', f.linked)
  await f.local('config', 'extensions.worktreeConfig', 'true')
  const path = 'custom hooks'
  expect((await f.command(f.linked, ['config', '--worktree', 'core.hooksPath', path])).status).toBe(0)
  expect(await f.install()).toMatchObject({ status: 1, stderr: expect.stringContaining('core.hooksPath') })
  expect(await f.command(f.linked, ['config', '--get', 'core.hooksPath'])).toMatchObject({ stdout: `${path}\n` })
  expect((await f.command(f.linked, ['config', '--worktree', '--unset', 'core.hooksPath'])).status).toBe(0)
  const hook = join(f.root, '.git', 'hooks', 'pre-push')
  const contents = '#!/bin/sh\nexit 0\n'
  writeFileSync(hook, contents, { mode: 0o755 })
  expect(await f.install()).toMatchObject({ status: 1, stderr: expect.stringContaining('already exists') })
  expect(readFileSync(hook, 'utf8')).toBe(contents)
})

it('refuses to install into a symlink to another repository’s hooks directory', async () => {
  const f = await fixture()
  const hooks = join(f.root, '.git', 'hooks')
  const target = join(f.remote, 'hooks')
  mkdirSync(target, { recursive: true })
  const existing = join(target, 'pre-receive')
  const contents = '#!/bin/sh\nexit 0\n'
  writeFileSync(existing, contents)
  const entries = readdirSync(target).sort()
  rmSync(hooks, { recursive: true, force: true })
  symlinkSync(target, hooks)

  const result = await f.install()
  expect(readdirSync(target).sort()).toEqual(entries)
  expect(readFileSync(existing, 'utf8')).toBe(contents)
  expect(readlinkSync(hooks)).toBe(target)
  expect(result).toMatchObject({ status: 1, stderr: expect.stringContaining('symlinked hooks directory') })
})
