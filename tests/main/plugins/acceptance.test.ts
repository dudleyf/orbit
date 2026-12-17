// @vitest-environment node
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acceptancePaths, ACCEPTANCE_ROOT_PREFIX, localAcceptancePaths, pluginAcceptanceTransport } from '../../../src/main/plugins/acceptanceMode'
import { digestOf } from '../../../src/main/plugins/github'
import { trustMode } from '../../../scripts/projects-trust-mode'

describe('Projects acceptance trust modes', () => {
  it('defaults to signed approval in fixture and release modes', () => {
    expect(trustMode(['--fixtures'])).toBe('signed')
    expect(trustMode(['--private', 'v1', 'v2'])).toBe('signed')
    expect(trustMode(['--public', 'v1', 'v2'])).toBe('signed')
  })

  it('allows local approval only for a fixture run', () => {
    expect(trustMode(['--fixtures', '--local-trust'])).toBe('local')
    expect(() => trustMode(['--private', '--local-trust'])).toThrow()
    expect(() => trustMode(['--public', 'v1', 'v2', '--local-trust'])).toThrow()
    expect(() => trustMode(['--local-trust'])).toThrow()
    expect(() => trustMode(['--fixtures', '--local-trust', '--local-trust'])).toThrow()
    expect(() => trustMode(['--fixtures', '--unknown'])).toThrow()
    expect(() => trustMode(['--public', 'v1', 'v1'])).toThrow()
  })
})

let root: string
beforeEach(() => {
  root = mkdtempSync(join(realpathSync('/private/tmp'), ACCEPTANCE_ROOT_PREFIX))
  for (const directory of ['data', 'electron', 'home']) mkdirSync(join(root, directory), { mode: 0o700 })
  writeFileSync(join(root, '.orbit-plugin-acceptance'), 'orbit\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('packaged acceptance boundaries', () => {
  it('requires an owned marked root and separate real profile paths', () => {
    expect(acceptancePaths(root)).toEqual({ root, data: join(root, 'data'), electron: join(root, 'electron'), home: join(root, 'home') })
    expect(() => acceptancePaths(join(root, 'data'))).toThrow('Unsafe')
    rmSync(join(root, '.orbit-plugin-acceptance'))
    expect(() => acceptancePaths(root)).toThrow()
  })

  it('rejects a symlinked profile or data file before activation', () => {
    symlinkSync(join(root, 'electron'), join(root, 'data', 'orbit.db'))
    expect(() => acceptancePaths(root)).toThrow('Unsafe plugin acceptance data link')
    rmSync(join(root, 'data', 'orbit.db'))
    rmSync(join(root, 'electron'), { recursive: true })
    symlinkSync(join(root, 'data'), join(root, 'electron'))
    expect(() => acceptancePaths(root)).toThrow('Unsafe plugin acceptance directory')
  })

  it('permits the temporary native Keychain bootstrap only with synthetic fixtures and the matching Chromium path', () => {
    const env = { ORBIT_PLUGIN_ACCEPTANCE_ROOT: root, ORBIT_PLUGIN_ACCEPTANCE_FIXTURES: '1', HOME: '/account-home' }
    const chromiumArg = '--user-data-dir=' + join(root, 'electron')
    expect(localAcceptancePaths(env, [chromiumArg])).toEqual(acceptancePaths(root))
    expect(localAcceptancePaths({ ...env, HOME: join(root, 'home') }, [])).toBeNull()
    expect(localAcceptancePaths({ ...env, ORBIT_PLUGIN_ACCEPTANCE_FIXTURES: '0' }, [])).toBeNull()
    expect(localAcceptancePaths({ ...env, ORBIT_PLUGIN_ACCEPTANCE_ROOT: undefined }, [])).toBeNull()
    expect(() => localAcceptancePaths(env, [])).toThrow('disposable Chromium profile')
    expect(() => localAcceptancePaths(env, ['--user-data-dir=/other-directory'])).toThrow('disposable Chromium profile')
    expect(() => localAcceptancePaths(env, [chromiumArg, chromiumArg])).toThrow('disposable Chromium profile')
    rmSync(join(root, 'home'), { recursive: true })
    symlinkSync(join(root, 'data'), join(root, 'home'))
    expect(() => localAcceptancePaths(env, [chromiumArg])).toThrow('Unsafe plugin acceptance directory')
  })

  it('provides only the selected synthetic releases, preserving byte identity at the transport boundary', async () => {
    const bytes = Buffer.from('isolated fixture')
    writeFileSync(join(root, 'v1.0.0.zip'), bytes)
    const request = pluginAcceptanceTransport(root)
    const repo = 'https://api.github.com/repos/orbit-fixture/session-shortcut'
    const release = await (await request(repo + '/releases/tags/v1.0.0')).json()
    expect(release).toMatchObject({ assets: [{ digest: 'sha256:' + digestOf(bytes) }] })
    const archive = await request(repo + '/releases/assets/301')
    expect(Buffer.from(await archive.arrayBuffer())).toEqual(bytes)
    expect((await request('https://example.test/other')).status).toBe(404)
  })
})
