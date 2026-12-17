// @vitest-environment node
import { expect, it } from 'vitest'
import { enrollment } from '../../../src/main/mobile/enrollment'
import { pilot } from './host'

it('binds the QR, owner consent and the new address to one authenticated peer', async () => {
  const host = await pilot()
  try {
    const expired = enrollment(host, 0)
    expect(await expired.receive('a', { action: 'pair', text: expired.token })).toEqual({ status: 'denied' })
    const e = enrollment(host)
    const pair = { action: 'pair', text: e.token }
    const claim = { action: 'claim' }
    const read = { action: 'read' }
    const result = await e.receive('a', pair)
    expect(result.code).toMatch(/^\d{6}$/)
    expect(await e.receive('b', pair)).toEqual({ status: 'denied' })
    expect(await e.receive('a', claim)).toEqual({ status: 'waiting' })
    expect(await host.handle('a', read)).toEqual({ status: 'denied' })
    expect(await e.approve('wrong', async () => 'unused')).toBe('retry')
    expect(await e.approve(result.code!, async peer => peer + '-only')).toBe('approved')
    expect(await e.receive('a', claim)).toEqual({ status: 'paired', address: 'a-only' })
    expect(await e.receive('b', claim)).toEqual({ status: 'denied' })
    expect(await e.receive('a', read)).toEqual({ status: 'denied' })
    expect((await host.handle('a', read)).status).toBe('ok')
    expect(await host.handle('b', read)).toEqual({ status: 'denied' })
    e.revoke()
    expect(await e.receive('a', claim)).toEqual({ status: 'denied' })
    expect(await host.handle('a', read)).toEqual({ status: 'denied' })
  } finally { host.dispose() }
})

it('fails closed after three mistakes or revocation during listener startup', async () => {
  const host = await pilot()
  try {
    for (const mistakes of [true, false]) {
      const e = enrollment(host)
      const result = await e.receive('a', { action: 'pair', text: e.token })
      if (mistakes) for (const status of ['retry', 'retry', 'denied']) {
        expect(await e.approve('incorrect', async () => 'unused')).toBe(status)
      }
      expect(await e.approve(result.code!, async () => {
        expect(mistakes).toBe(false)
        e.revoke()
        return 'secret'
      })).toBe('denied')
      expect(await host.handle('a', { action: 'read' })).toEqual({ status: 'denied' })
    }
  } finally { host.dispose() }
})
