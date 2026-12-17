import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { macOSBlocks } from '../../../src/main/folderGrant'
import { boardRows } from '../../../src/main/outside/file'
import { FakeAdapter } from '../../../src/main/providers/fake'
import { replyToSession } from '../../../src/main/sessions'
import { openDb } from '../../../src/main/store/db'
import { listEventsForRun, listOpenPendingForRun } from '../../../src/main/store/runs'
import { RunSupervisor } from '../../../src/main/supervisor'
import { msg } from '../helpers'

// This fixture has no path to a user's database, account, live provider or terminal.
// The local pipe simulates the owner's confirmation of the phone's public key.
export async function pilot() {
  const root = mkdtempSync(join(tmpdir(), 'orbit-mobile-'))
  const previous = process.env.ORBIT_HOME
  process.env.ORBIT_HOME = root
  const db = openDb(join(root, 'pilot.db'))
  const agent = new FakeAdapter('claude')
  const supervisor = new RunSupervisor(db, {
    claude: agent, codex: new FakeAdapter('codex'), gemini: new FakeAdapter('gemini'), dot: new FakeAdapter('dot'),
  }, () => {})
  const deps = { db, supervisor, sources: [], home: root, folderChecks: macOSBlocks() }
  const run = await supervisor.startRun('claude', msg('Check the checkout totals'), { folder: root })
  const ref = { type: 'run' as const, id: run.id }
  agent.emit(run.id, { type: 'message', role: 'assistant', text: 'Two checks failed. Should I rerun them?', final: true })
  agent.emit(run.id, { type: 'turn.completed' })

  let owner: string | undefined
  let invitation: { token: string; until: number } | undefined
  let candidate: string | undefined
  let generation: string | undefined
  const command = 'npm test'
  const receipts = new Map<string, { input: string; status: string }>()

  function invite(now = Date.now()) {
    candidate = undefined
    invitation = { token: randomUUID(), until: now + 120_000 }
    return invitation.token
  }
  function confirm(peer: string) {
    if (!invitation || Date.now() >= invitation.until || peer !== candidate || owner) return false
    owner = peer
    invitation = candidate = undefined
    return true
  }
  function revoke() {
    owner = invitation = candidate = undefined
    receipts.clear()
  }
  function ask() {
    generation = randomUUID()
    agent.emit(run.id, { type: 'request.opened', providerRequestId: 'tool', kind: 'approval', prompt: { tool_name: 'Bash', input: { command } } })
  }
  function snapshot() {
    const [row] = boardRows(db, [], { home: root, only: 'runs' })
    const messages = listEventsForRun(db, run.id, { type: 'message' }).flatMap(e => e.type === 'message' ? [e.text] : [])
    const pending = listOpenPendingForRun(db, run.id)[0]
    return { status: 'ok', session: run.id, title: row!.title, messages, ...(pending ? { command, generation } : {}) }
  }

  // The gateway serializes requests. Only the authenticated WireGuard peer identifies
  // the caller. This closed fixture has one session, one possible tool and one phone.
  async function handle(peer: string, raw: unknown) {
    if (!raw || typeof raw !== 'object' || !peer) return { status: 'invalid' }
    const { action, session, text, id, generation: seen } = raw as Record<string, unknown>
    if (action === 'pair') {
      if (owner || candidate || !invitation || invitation.token !== text || Date.now() >= invitation.until) return { status: 'denied' }
      candidate = peer
      return { status: 'confirm' }
    }
    if (owner !== peer) return { status: 'denied' }
    if (action === 'read') return snapshot()
    if (session !== run.id || typeof id !== 'string' || !id || id.length > 80) return { status: 'invalid' }
    const input = JSON.stringify([action, session, text, seen])
    const prior = receipts.get(id)
    if (prior) return { status: prior.input === input ? prior.status : 'conflict' }
    const receipt = { input, status: 'unknown' }
    if (action === 'reply') {
      if (typeof text !== 'string' || !text.trim() || text.length > 1000 || /^[!/]/.test(text.trimStart())) return { status: 'invalid' }
      if (listOpenPendingForRun(db, run.id).length) return { status: 'busy' }
      receipts.set(id, receipt)
      await replyToSession(deps, ref, msg(text))
      receipt.status = 'accepted'
      ask()
    } else if (action === 'allow' || action === 'deny') {
      const pending = listOpenPendingForRun(db, run.id)[0]
      if (!pending || !generation || seen !== generation) return { status: 'stale' }
      receipts.set(id, receipt)
      const answer = await supervisor.answer(pending.id, { kind: 'approval', decision: action === 'allow' ? 'accept' : 'decline' })
      receipt.status = answer.ok ? 'answered' : 'stale'
      if (answer.ok) {
        agent.emit(run.id, { type: 'message', role: 'assistant', text: action === 'allow' ? 'Simulated rerun complete.' : 'Rerun cancelled.', final: true })
        agent.emit(run.id, { type: 'turn.completed' })
      }
    } else return { status: 'invalid' }
    return { status: receipt.status }
  }
  return {
    invite, confirm, revoke, handle, agent, snapshot,
    async answerOnMac() {
      const pending = listOpenPendingForRun(db, run.id)[0]!
      await supervisor.answer(pending.id, { kind: 'approval', decision: 'decline' })
      ask() // Same underlying request key, fresh presentation.
    },
    dispose() {
      db.close()
      if (previous === undefined) delete process.env.ORBIT_HOME
      else process.env.ORBIT_HOME = previous
      rmSync(root, { recursive: true, force: true })
    },
  }
}
