// @vitest-environment node
import { expect, it } from 'vitest'
import { pilot } from './host'

it('accepts only a confirmed peer and one scoped reply, and rejects stale decisions', async () => {
  const h = await pilot()
  try {
    const device = 'device'
    const pair = (text: string) => h.handle(device, { action: 'pair', text })
    expect(await pair(h.invite(0))).toEqual({ status: 'denied' })
    const token = h.invite()
    expect(await pair(token)).toEqual({ status: 'confirm' })
    expect(h.confirm('other')).toBe(false)
    expect(h.confirm(device)).toBe(true)
    expect(await pair(token)).toEqual({ status: 'denied' })
    const reply = { action: 'reply', id: 'a', session: h.snapshot().session, text: 'Investigate' }
    for (const text of ['  !test', '/new', '', 'a'.repeat(1001)]) {
      expect(await h.handle(device, { ...reply, text })).toEqual({ status: 'invalid' })
    }
    expect(await h.handle(device, { ...reply, session: 'elsewhere' })).toEqual({ status: 'invalid' })
    expect(await h.handle('other', reply)).toEqual({ status: 'denied' })
    expect(await h.handle(device, reply)).toEqual({ status: 'accepted' })
    expect(await h.handle(device, reply)).toEqual({ status: 'accepted' })
    expect(await h.handle(device, { ...reply, text: 'oops' })).toEqual({ status: 'conflict' })
    expect(h.agent.callsOf('send')).toHaveLength(1)
    const answer = { action: 'deny', session: reply.session, generation: h.snapshot().generation, id: 'b' }
    await h.answerOnMac()
    expect(await h.handle(device, answer)).toEqual({ status: 'stale' })
    const current = { ...answer, generation: h.snapshot().generation }
    expect(await h.handle(device, current)).toEqual({ status: 'answered' })
    expect(await h.handle(device, current)).toEqual({ status: 'answered' })
    expect(h.agent.callsOf('answer').map(c => c.answer)).toEqual([
      { kind: 'approval', decision: 'decline' }, { kind: 'approval', decision: 'decline' },
    ])
    h.revoke()
    expect(await h.handle(device, reply)).toEqual({ status: 'denied' })
  } finally {
    h.dispose()
  }
})
