// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, linkSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeTestProfileTrust } from '../../../scripts/testProfileTrust'
import { profilePayload } from '../../../src/main/plugins/profilePayload'
import { verifyProfileTrust } from '../../../src/main/plugins/profileTrust'

let root: string
let directory: string
let pem: string
let signature: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orbit-connector-'))
  directory = join(root, 'connector-trust')
  pem = join(directory, 'reviewer.pem')
  signature = join(directory, 'profile.sig')
})
afterEach(() => rmSync(root, { force: true, recursive: true }))

function denied() {
  expect(() => verifyProfileTrust(directory)).toThrow(/^denied$/)
}

describe('separately pinned connector review', () => {
  it('matches each reviewed source byte-for-byte across the CLI and Vite build', () => {
    const profile = JSON.parse(profilePayload)
    expect(profile).toMatchObject({
      purpose: 'Orbit connector approval v1', permission: 'connectors.read:codex-reads',
      provider: 'codex_apps', connector: 'linear',
    })
    expect(Object.keys(profile.sha256)).toContain('src/main/plugins/linearProfile.ts')
    for (const [path, digest] of Object.entries(profile.sha256)) {
      expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(digest)
    }
  })

  it('denies missing trust, accepts the signed host policy and notices removal without restart', () => {
    denied()
    writeTestProfileTrust(directory)
    verifyProfileTrust(directory)
    expect(() => writeTestProfileTrust(directory)).toThrow()
    unlinkSync(pem)
    denied()
  })

  it('rejects a self-signed proof, changed host policy or removed signature', () => {
    writeTestProfileTrust(directory)
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    writeFileSync(signature, sign(null, Buffer.from(profilePayload), privateKey))
    denied()
    writeFileSync(pem, publicKey.export({ type: 'spki', format: 'pem' }))
    verifyProfileTrust(directory)
    const other = JSON.parse(profilePayload)
    other.sha256['src/main/plugins/linearProfile.ts'] = '0'.repeat(64)
    writeFileSync(signature, sign(null, Buffer.from(JSON.stringify(other, null, 2) + '\n'), privateKey))
    denied()
    unlinkSync(signature)
    denied()
  })

  it.each(['symlink', 'directory', 'hardlink', 'writable', 'file', 'oversize', 'trailing', 'short', 'private'])(
    'rejects unsafe trust inputs without revealing paths (%s)', kind => {
      writeTestProfileTrust(directory)
      if (kind === 'symlink' || kind === 'directory') {
        const path = kind === 'symlink' ? pem : directory
        renameSync(path, path + '.link')
        symlinkSync(path + '.link', path)
      }
      if (kind === 'hardlink') linkSync(signature, join(root, 'extra'))
      if (kind === 'writable') chmodSync(directory, 0o777)
      if (kind === 'file') chmodSync(pem, 0o660)
      if (kind === 'oversize') writeFileSync(signature, Buffer.alloc(65))
      if (kind === 'short') writeFileSync(signature, Buffer.alloc(63))
      if (kind === 'trailing') writeFileSync(pem, readFileSync(pem, 'utf8') + 'another key')
      if (kind === 'private') {
        const { privateKey } = generateKeyPairSync('ed25519')
        writeFileSync(pem, privateKey.export({ type: 'pkcs8', format: 'pem' }))
        writeFileSync(signature, sign(null, Buffer.from(profilePayload), privateKey))
      }
      denied()
    })
})
