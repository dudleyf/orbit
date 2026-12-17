import { helpers } from './helpers'
import { expect, it, onTestFinished } from 'vitest'
import { pilot } from './host'

for (const relay of [false, true]) {
  it('Swift to Orbit via ' + (relay ? 'forced DERP' : 'automatic routing'), async () => {
    const host = await pilot()
    const children = helpers()
    onTestFinished(async () => { await children.dispose() })
    try {
      const gateway = children.start('gateway', { relay })
      const phone = children.start('phone', { relay })
      const second = children.start('phone', { relay })
      const { address } = await gateway.read()
      const { key } = await phone.read()
      await second.read()
      phone.write(address)
      second.write(address)
      const send = async (request: object, drop = false, device = phone) => {
        device.write(JSON.stringify(request))
        const frame = await Promise.race([
          gateway.read(),
          device.done.then(() => { throw new Error('Phone exited before forwarding the request') }),
        ])
        const result = await host.handle(frame.peer, frame.request)
        gateway.write(drop ? 'drop' : JSON.stringify(result))
        return device.read()
      }
      const read = { action: 'read' }
      const start = performance.now()
      expect((await send(read)).status).toBe('denied')
      const pair = { action: 'pair', text: host.invite() }
      expect((await send(pair)).status).toBe('confirm')
      expect((await send(read)).status).toBe('denied')
      expect(host.confirm(key)).toBe(true)
      const { session, messages } = await send(read)
      expect(messages.at(-1)).toContain('Two checks')
      const elapsed = Math.round(performance.now() - start)
      expect((await send(pair, false, second)).status).toBe('denied')
      expect((await send(read, false, second)).status).toBe('denied')

      const reply = { action: 'reply', id: 'one', session, text: 'Rerun just the two failing checks.' }
      expect((await send(reply, true)).status).toBe('unknown')
      expect((await send(reply)).status).toBe('accepted')
      expect(host.agent.callsOf('send').map(c => c.text)).toEqual([reply.text])
      const next = await send(read)
      expect(next.messages.at(-1)).toBe(reply.text)
      expect(next.command).toBe('npm test')
      const decide = { action: 'allow', id: 'two', session, generation: next.generation }
      await host.answerOnMac()
      expect((await send(decide)).status).toBe('stale')
      expect((await send({ ...decide, id: 'three', generation: (await send(read)).generation })).status).toBe('answered')
      expect((await send(read)).messages.at(-1)).toBe('Simulated rerun complete.')
      expect(host.agent.callsOf('answer').map(c => c.answer)).toEqual([
        { kind: 'approval', decision: 'decline' }, { kind: 'approval', decision: 'accept' },
      ])
      phone.write('path')
      const { path } = await phone.read()
      if (relay) expect(path).toBe('relay')
      else expect(['direct', 'relay']).toContain(path)
      host.revoke()
      expect((await send({ ...reply, id: 'four' })).status).toBe('denied')
      expect((await send(read)).status).toBe('denied')
      console.log(JSON.stringify({ relay, path, firstReadMs: elapsed, sends: host.agent.callsOf('send').length }))
    } finally {
      await children.dispose()
      host.dispose()
    }
  })
}
