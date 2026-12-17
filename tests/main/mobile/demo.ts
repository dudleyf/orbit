import { device } from './device'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { helpers } from './helpers'
import { pilot } from './host'

async function demo() {
  const children = helpers()
  const host = await pilot()
  const shutdown = () => { void children.dispose() }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  try {
    const capture = process.argv.includes('--verify') ? mkdtempSync(join(tmpdir(), 'orbit-pilot-capture-')) : undefined
    const gateway = children.start('gateway')
    const phone = children.start('companion', { capture })
    void phone.done.then(gateway.stop)
    void gateway.done.then(phone.stop)
    const { address } = await gateway.read()
    const expectedKey = await phone.line()
    phone.end(address + '\n' + host.invite())
    let drop = Boolean(capture)
    for await (const line of gateway.lines) {
      if (line === 'PASS') break // Test binary closed its listener on stdin EOF.
      const { peer, request } = JSON.parse(line)
      const result = await host.handle(peer, request)
      if (result.status === 'confirm' && !host.confirm(expectedKey)) throw new Error('Unexpected peer')
      if (drop && result.status === 'accepted') {
        drop = false
        gateway.write('drop')
      } else gateway.write(JSON.stringify(result))
    }
    if (await phone.done !== 0) throw new Error('Pilot did not complete')
    if (capture) {
      if (drop || host.agent.callsOf('send').length !== 1 || host.agent.callsOf('answer').length !== 1) throw new Error('Incorrect delivery count')
      console.log('Verified one send and one decision. Capture saved in ' + capture)
    }
  } finally {
    process.off('SIGINT', shutdown)
    process.off('SIGTERM', shutdown)
    await children.dispose()
    host.dispose()
  }
}
if (process.argv.includes('--device')) {
  void device(process.env.ORBIT_PILOT_RELAY, process.argv.includes('--verify'))
} else void demo()
