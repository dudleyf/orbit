import { generateKeyPairSync, sign } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { profilePayload } from '../src/main/plugins/profilePayload'

/** Test-only. The disposable key never reaches disk and this helper cannot overwrite a pin. */
export function writeTestProfileTrust(directory: string): void {
  const parent = realpathSync(dirname(directory))
  const stat = lstatSync(parent)
  if (basename(directory) !== 'connector-trust' || stat.uid !== process.getuid?.() || (stat.mode & 0o022) ||
      ![tmpdir(), '/private/tmp'].some(temp => parent.startsWith(realpathSync(temp) + sep))) {
    throw new Error('Expected a disposable Orbit profile')
  }
  const trust = join(parent, 'connector-trust')
  mkdirSync(trust, { mode: 0o700 })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const options = { flag: 'wx', mode: 0o600 }
  writeFileSync(join(trust, 'reviewer.pem'), publicKey.export({ type: 'spki', format: 'pem' }), options)
  writeFileSync(join(trust, 'profile.sig'), sign(null, Buffer.from(profilePayload), privateKey), options)
}
