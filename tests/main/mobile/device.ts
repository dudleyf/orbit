import { helpers } from './helpers'
import { enrollment } from '../../../src/main/mobile/enrollment'
import { pilot } from './host'

// One Mac window owns both listeners. Closing it tears down the entire trial.
// The desktop rehearsal passes decoded QR bytes over a private pipe.
export async function device(region?: string, verify = false) {
  if (verify && region) throw new Error('Verification runs locally only')
  const children = helpers()
  const host = await pilot()
  const e = enrollment(host)
  const bootstrap = children.start('gateway', { region })
  const mac = children.start('pairing', { local: !region })
  const phone = region ? undefined : children.start('device', { capture: verify ? 'verify' : undefined })
  let session: ReturnType<typeof children.start> | undefined
  let expired = false
  let attached = false
  let retried = false
  const expire = () => {
    expired = true
    e.revoke()
    mac.write('expired')
    void bootstrap.stop()
    void session?.stop()
  }
  const expiry = setTimeout(expire, Math.max(0, e.expires - Date.now()))
  const stop = () => { e.revoke(); void children.dispose() }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)

  async function consent() {
    for await (const input of mac.lines) {
      if (input === 'revoke') { e.revoke(); return }
      const status = await e.approve(input, async peer => {
        session = children.start('gateway', { region, peer })
        return (await session.read()).address
      })
      if (status === 'approved') mac.write('connecting')
      else if (status === 'retry') {
        retried = true
        mac.write('retry')
      } else expire()
    }
  }

  async function serve(listener: ReturnType<typeof children.start>) {
    for await (const line of listener.lines) {
      if (line === 'PASS') break
      const { peer, request } = JSON.parse(line)
      const response = await host.handle(peer, request)
      listener.write(JSON.stringify(response))
      if (!attached && response.status === 'ok') {
        attached = true
        clearTimeout(expiry)
        await bootstrap.stop()
        mac.write('connected')
      }
    }
    if (!expired) throw new Error('Session listener exited')
    await mac.done
  }

  async function pair() {
    for await (const line of bootstrap.lines) {
      if (line === 'PASS') break
      const { peer, request } = JSON.parse(line)
      const result = await e.receive(peer, request)
      bootstrap.write(JSON.stringify(result))
      if (result.status === 'confirm') {
        mac.write('code')
        if (verify && phone) mac.write('verify ' + await phone.line())
      }
      if (result.status === 'paired' && session) return serve(session)
    }
    if (!expired) throw new Error('Pairing listener exited')
    await mac.done
  }

  try {
    const { address } = await bootstrap.read()
    mac.write(JSON.stringify({ orbit: 1, address, token: e.token }))
    if (phone) phone.end(await mac.line())
    const tasks: Promise<unknown>[] = [consent(), pair(), mac.done]
    if (phone) tasks.push(phone.done)
    await Promise.race(tasks)
    if (verify && (!retried || !attached || host.agent.callsOf('send').length !== 1 || host.agent.callsOf('answer').length !== 1 ||
        await phone?.done !== 0)) throw new Error('Device rehearsal failed')
    if (verify) console.log('Verified QR decode, PIN retry, consent, private session, reconnect, reply and approval.')
  } finally {
    clearTimeout(expiry)
    e.revoke()
    await children.dispose()
    host.dispose()
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}
