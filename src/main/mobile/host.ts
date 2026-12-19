import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { SafeStorage } from 'electron'
import { isRecord } from '../../shared/guards'
import { stmt, transaction } from '../store/db'
import { mobileAlerts } from './alerts'
import { dropWaitingFollowUps } from './controls'
import { enrollment } from './enrollment'
import { mobileHome } from './home'
import { mobileRun, selected, type MobileDeps, type Target } from './run'

type Scope = Target | 'home'
interface Grant { target: Scope; peer: string; identity: object; interactive?: boolean; work?: boolean }
type Vault = Pick<SafeStorage, 'encryptStringAsync' | 'decryptStringAsync' | 'isAsyncEncryptionAvailable'>

export function mobilePipe(bin: string, pairing = false) {
  const child = spawn(join(bin, pairing ? 'orbit-pairing' : 'orbit-mobile'), [], {
    // No inherited debug, test automation or provider settings in either helper.
    env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, ORBIT_PAIR_LIVE: '1' },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const output = createInterface({ input: child.stdout })
  const lines = output[Symbol.asyncIterator]()
  const closed = once(output, 'close').then(() => undefined, () => undefined)
  const stop = () => { child.stdin.end(); child.kill() }
  child.on('error', () => child.stdout.destroy())
  child.stdin.on('error', stop)
  return {
    lines, closed, stop,
    send: (line: string) => { if (child.stdin.writable) child.stdin.write(line + '\n') },
    async start(peer?: string, identity?: object): Promise<{ address: string; identity: object }> {
      child.stdin.write(JSON.stringify({ peer, identity }) + '\n')
      const first = await lines.next()
      if (first.done) throw new Error('Mobile helper unavailable')
      const result = JSON.parse(first.value)
      if (!result.address || (peer && !result.identity)) throw new Error('Invalid mobile helper')
      return result
    },
  }
}

type Pipe = ReturnType<typeof mobilePipe>
type StatusHelper = { peer: string; pipe: Pipe; expires: number; address?: string }
const statusLeaseMs = 24 * 60 * 60 * 1000

export class MobileHost {
  private close?: () => void
  private connected = false
  // Identifies this connection attempt even after a disconnect. The same
  // saved phone must still be revocable if the gateway exits during consent.
  private attempt = 0
  get revision() { return this.attempt }

  target?: Scope
  constructor(private deps: MobileDeps, private vault: Vault, private launch: (pairing: boolean) => Pipe, private problem: () => void,
    private changed: () => void = () => {}) {}

  get state() {
    if (this.connected) return 'paired'
    if (this.close) return 'connecting'
    return this.hasGrant ? 'offline' : 'off'
  }

  get hasGrant() {
    return !!stmt(this.deps.db, 'SELECT 1 FROM mobile_grant').get()
  }

  private grant?: Grant
  get interactive() {
    return this.connected && this.grant?.target === 'home' && this.grant.interactive === true
  }

  get workEnabled() {
    return this.interactive && this.grant?.work === true
  }

  async setControls(enabled: boolean) {
    const grant = this.grant
    if (!this.connected || grant?.target !== 'home' || (enabled ? this.workEnabled : !this.interactive)) return
    const updated = { ...grant, interactive: enabled, work: enabled }
    const sealed = await this.vault.encryptStringAsync(JSON.stringify(updated))
    if (this.grant !== grant) return
    stmt(this.deps.db, 'UPDATE mobile_grant SET sealed=? WHERE id=1').run(sealed)
    if (!enabled) dropWaitingFollowUps(this.deps.db)
    this.grant = updated
    this.attempt++
    this.changed()
  }

  private disconnect() {
    this.grant = undefined
    this.close?.()
    this.close = undefined
    this.connected = false
    this.target = undefined
  }

  stop() {
    this.disconnect()
    this.changed()
  }

  revoke() {
    this.disconnect()
    const { db } = this.deps
    try {
      transaction(db, () => {
        db.exec('DELETE FROM mobile_grant; DELETE FROM mobile_receipts; DELETE FROM mobile_starts')
      })
    } finally {
      this.changed()
    }
  }

  // A connection owns all its helpers. Neither a late PIN nor an outstanding
  // Keychain read can bring back access after the user cancels or quits.
  start(target?: Scope) {
    if (this.close || (target ? this.state !== 'off' : this.state !== 'offline')) return
    const pipes = new Set<Pipe>()
    let status: StatusHelper | undefined
    let statusTimer: NodeJS.Timeout | undefined
    const stopStatus = () => {
      const current = status
      status = undefined
      clearTimeout(statusTimer)
      statusTimer = undefined
      current?.pipe.stop()
    }
    const liveStatus = () => {
      if (status && Date.now() >= status.expires) stopStatus()
      return status
    }
    const renewStatus = (helper: StatusHelper) => {
      clearTimeout(statusTimer)
      helper.expires = Date.now() + statusLeaseMs
      statusTimer = setTimeout(() => { if (status === helper) stopStatus() }, statusLeaseMs)
      statusTimer.unref()
    }
    const active = () => this.close === close
    const close = () => {
      clearTimeout(timer)
      stopStatus()
      for (const pipe of pipes) pipe.stop()
    }
    const fail = () => {
      if (!active()) return
      this.stop()
      this.problem()
    }
    const launch = (pairing = false) => {
      if (!active()) throw new Error('Cancelled')
      const pipe = this.launch(pairing)
      pipes.add(pipe)
      return pipe
    }
    const { db } = this.deps
    let timer: ReturnType<typeof setTimeout> | undefined
    this.attempt++
    this.close = close
    this.target = target
    this.changed()

    // This listener accepts a different WireGuard identity and has no Home
    // dispatcher, so it cannot resolve a link or open a session.
    const statusAddress = (peer: string, summary: () => { status: string; explore: string }) => {
      const existing = liveStatus()
      if (existing?.peer === peer) {
        renewStatus(existing)
        return existing.address
      }
      stopStatus()
      try {
        const pipe = this.launch(false)
        const current: StatusHelper = { peer, pipe, expires: 0 }
        status = current
        renewStatus(current)
        const discard = () => { if (status === current) stopStatus() }
        void pipe.closed.then(discard)
        // Home serves one exchange at a time. Let it respond immediately and
        // include the new address on the next poll, even if relay setup is slow.
        void pipe.start(peer).then(async ({ address }) => {
          if (!active() || liveStatus() !== current || typeof address !== 'string' || !address) return
          current.address = address
          for await (const line of pipe.lines) {
            if (!active() || liveStatus() !== current) return
            const { peer: sender, request } = JSON.parse(line)
            const result = sender === peer && isRecord(request) && request.action === 'summary' &&
              Object.keys(request).length === 1 ? summary() : { status: 'denied' }
            pipe.send(JSON.stringify(result))
          }
        }).then(discard, discard)
      } catch {
        stopStatus()
      }
      return undefined
    }

    const serve = async (pipe: Pipe, grant: Grant, onRead?: () => Promise<void>) => {
      this.grant = grant
      const deps = { ...this.deps, interactive: () => active() && this.interactive, controlRevision: () => this.revision }
      void pipe.closed.then(fail)
      const alerts = grant.target === 'home' ? mobileAlerts(deps, grant.peer) : undefined
      const handle = grant.target === 'home' ? mobileHome(deps, grant.peer, active) : mobileRun(this.deps, grant.target, grant.peer, active)
      for await (const line of pipe.lines) {
        if (!active()) return
        const { peer, request } = JSON.parse(line)
        if (onRead && request?.action !== 'read') { pipe.send('{"status":"denied"}'); continue }
        let result
        if (alerts && isRecord(request) &&
            (request.action === 'summary' || request.action === 'subscribe' || request.action === 'unsubscribe')) {
          result = { status: 'denied' }
          if (peer === grant.peer) {
            if (request.action === 'unsubscribe') {
              stopStatus()
              result = { status: 'ok' }
            } else if (request.action === 'summary') {
              const key = request.text
              const address = typeof key === 'string' && key !== peer && /^nodekey:[0-9a-f]{64}$/.test(key)
                ? statusAddress(key, alerts.summary) : undefined
              if (!active()) return
              const summary = alerts.foreground(request)
              result = summary
              if (address && liveStatus()?.address === address) {
                const reply = { ...summary, address }
                if (Buffer.byteLength(JSON.stringify(reply)) < 64 * 1024) result = reply
                else stopStatus()
              }
            }
          }
        } else if (peer === grant.peer && grant.target === 'home' && isRecord(request) &&
                   typeof request.action === 'string' && request.action.startsWith('work') && !this.workEnabled) {
          // Existing sealed grants predate access to tasks, shifts and saved agents.
          result = { status: 'locked' }
        } else {
          result = await handle(peer, request)
        }
        if (!active()) return
        if (onRead && result.status === 'ok') {
          await onRead()
          if (!active()) return
          onRead = undefined
        }
        pipe.send(JSON.stringify(result))
      }
      fail()
    }

    const restore = async () => {
      const row = stmt(db, 'SELECT sealed FROM mobile_grant').get()
      if (!(row?.sealed instanceof Uint8Array)) throw new Error('Missing mobile grant')
      const decrypted = await this.vault.decryptStringAsync(Buffer.from(row.sealed))
      if (!active()) return
      const grant: Grant = JSON.parse(decrypted.result)
      if (!grant.peer || !grant.identity || (grant.target !== 'home' && !selected(this.deps, grant.target))) throw new Error('Unavailable session')
      this.target = grant.target
      const pipe = launch()
      await pipe.start(grant.peer, grant.identity)
      if (!active()) return
      this.connected = true
      this.changed()
      await serve(pipe, grant)
    }

    const pair = async (session: Scope) => {
      if (!await this.vault.isAsyncEncryptionAvailable() || !active() || (session !== 'home' && !selected(this.deps, session))) throw new Error('Unavailable')
      const bootstrap = launch()
      const { address } = await bootstrap.start()
      const mac = launch(true)
      const version = session === 'home' ? 3 : 2
      const invite = enrollment(undefined, Date.now(), version)
      timer = setTimeout(fail, Math.max(0, invite.expires - Date.now()))
      mac.send(JSON.stringify({ orbit: version, address, token: invite.token }))
      let saved: { grant: Grant; pipe: Pipe; sealed: Buffer } | undefined
      // A native red-window close sends EOF without a button action. Wait for
      // the actual connected screen before making the new grant persistent.
      let displayed!: () => void
      const shown = new Promise<void>(resolve => { displayed = resolve })
      const consent = async () => {
        for await (const input of mac.lines) {
          if (!active()) return
          // The phone can finish its first read while the window still shows Close.
          if (input === 'displayed') { displayed(); continue }
          if (input === 'revoke') {
            try { this.revoke() } catch { this.problem() }
            return
          }
          if (this.connected) return
          const status = await invite.approve(input, async peer => {
            const pipe = launch()
            const endpoint = await pipe.start(peer)
            const grant = { peer, identity: endpoint.identity, target: session }
            const sealed = await this.vault.encryptStringAsync(JSON.stringify(grant))
            saved = { grant, pipe, sealed }
            return endpoint.address
          })
          if (status === 'denied') return fail()
          mac.send(status === 'approved' ? 'connecting' : 'retry')
        }
        if (active() && !this.connected) this.stop()
      }
      void consent().catch(fail)
      for await (const line of bootstrap.lines) {
        if (!active()) return
        const { peer, request } = JSON.parse(line)
        const result = await invite.receive(peer, request)
        bootstrap.send(JSON.stringify(result))
        if (result.status === 'confirm') mac.send('code')
        if (result.status === 'paired' && saved) {
          const { grant, pipe, sealed } = saved
          // Keep the bootstrap alive until the phone proves it received the new address.
          return serve(pipe, grant, async () => {
            mac.send('connected')
            await shown
            if (!active()) return
            stmt(db, 'INSERT INTO mobile_grant(id,sealed) VALUES(1,?)').run(sealed)
            clearTimeout(timer)
            this.connected = true
            this.changed()
            invite.revoke()
            bootstrap.stop()
          })
        }
      }
      fail()
    }
    void (target ? pair(target) : restore()).catch(fail)
  }
}
