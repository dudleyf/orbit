import { randomInt } from 'node:crypto'
import type { pilot } from './host'

// Only the disposable listener accepts the QR. A second listener admits the
// confirmed WireGuard key alone. No session request ever runs on the first.
export function enrollment(host: Awaited<ReturnType<typeof pilot>>, now = Date.now()) {
  const token = host.invite(now)
  const expires = now + 120_000
  const code = String(randomInt(1_000_000)).padStart(6, '0')
  let candidate: string | undefined
  let endpoint: string | undefined
  let closed = false
  let attempts = 0
  const available = () => !closed && Date.now() < expires
  const denied: { status: string; code?: string; address?: string } = { status: 'denied' }

  function revoke() {
    closed = true
    endpoint = undefined
    host.revoke()
  }

  return {
    token, expires, revoke,
    async receive(peer: string, request: { action?: unknown; text?: unknown } | null) {
      if (!available() || !request || !peer) return denied
      if (request.action === 'pair' && !candidate && request.text === token) {
        candidate = peer
        const result = await host.handle(peer, request)
        if (available() && result.status === 'confirm') return { status: 'confirm', code }
        revoke()
      }
      if (request.action !== 'claim' || candidate !== peer || !available()) return denied
      return endpoint ? { status: 'paired', address: endpoint } : { status: 'waiting' }
    },
    async approve(input: string, open: (peer: string) => Promise<string>) {
      if (!available() || !candidate || endpoint) return 'denied'
      if (input !== code) {
        if (++attempts < 3) return 'retry'
        revoke()
        return 'denied'
      }
      const address = await open(candidate)
      if (!available() || !host.confirm(candidate)) return 'denied'
      endpoint = address
      return 'approved'
    },
  }
}
