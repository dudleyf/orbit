import { execFileSync } from 'node:child_process'

export function beforePack({ packager }) {
  execFileSync('bash', ['scripts/build-mobile.sh'], { cwd: packager.projectDir, stdio: 'inherit' })
}
