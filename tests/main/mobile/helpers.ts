import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

/** Both launchers own all the helpers they start, including on partial startup. */
export function helpers() {
  let closing = false
  const stops: Array<() => Promise<void>> = []
  function start(name: string, options: { relay?: boolean; capture?: string; peer?: string; region?: string; local?: boolean } = {}) {
    if (closing) throw new Error('Pilot closed before helper launch')
    const env = { ...process.env }
    delete env.PILOT_CAPTURE
    delete env.PILOT_PEER
    delete env.PILOT_RELAY
    delete env.PILOT_LOCAL
    if (options.peer) env.PILOT_PEER = options.peer
    if (options.region) env.PILOT_RELAY = options.region
    if (options.local) env.PILOT_LOCAL = '1'
    if (options.capture) env.PILOT_CAPTURE = options.capture
    if (options.relay !== undefined) env.TS_DEBUG_ALWAYS_USE_DERP = String(options.relay)
    const child = spawn(join(process.env.MOBILE_BUILD!, name), [], { env, stdio: ['pipe', 'pipe', 'inherit'] })
    const done = new Promise<number | null>((resolve) => child.once('close', resolve))
    const stop = async () => {
      child.stdin.end()
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill()
      await done
    }
    stops.push(stop)
    let failure: Error | undefined
    child.on('error', (err) => { failure = err })
    child.stdin.on('error', (err) => { failure = err; void stop() })
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    async function line(): Promise<string> {
      const result = await lines.next()
      if (failure) throw failure
      if (result.done) throw new Error(name + ' stopped before returning a result')
      return result.value
    }
    return {
      stop, done, line, lines,
      read: async () => JSON.parse(await line()),
      write: (value: string) => child.stdin.write(value + '\n'),
      end: (value: string) => child.stdin.end(value + '\n'),
    }
  }
  async function dispose() {
    closing = true
    await Promise.all(stops.map(stop => stop()))
  }
  return { start, dispose }
}
