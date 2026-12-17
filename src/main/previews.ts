import { execFile } from 'node:child_process'
import { readDescendants } from './terminal/manager'
import type { Preview } from '../shared/shell'

/** A TCP listener is a candidate only. Never send a request to discover the protocol. */
export function listeners(text: string, owners: ReadonlySet<number>): Preview[] {
  const candidates = new Map<string, Preview>()
  const other = new Set<string>()
  let pid = 0
  let family = ''
  for (const field of text.split('\n')) {
    if (field.startsWith('p')) pid = Number(field.slice(1))
    if (field.startsWith('t')) family = field.slice(1)
    const socket = /^n(127\.0\.0\.1|\[::1\]|\*):(\d{1,5})$/.exec(field)
    if (!socket || !pid || Number(socket[2]) < 1 || Number(socket[2]) > 65535) continue
    const host = socket[1] === '*' ? (family === 'IPv6' ? '[::1]' : '127.0.0.1') : socket[1]
    const address = host + ':' + socket[2]
    if (owners.has(pid)) candidates.set(address, { address, pid })
    else other.add(address)
  }
  return [...candidates.values()].filter((p) => !other.has(p.address))
}

export async function discover(roots: () => number[]): Promise<Preview[]> {
  const before = roots()
  if (!before.length) return []
  const owners = new Set([...before, ...await readDescendants(before)])
  const sockets = await new Promise<string>((resolve) =>
    execFile('/usr/sbin/lsof', ['-nP', '-w', '-iTCP', '-sTCP:LISTEN', '-Fptn'], { encoding: 'utf8' }, (err, out) => resolve(err ? '' : out)),
  )
  const after = roots()
  return before.every((pid) => after.includes(pid)) ? listeners(sockets, owners) : []
}
