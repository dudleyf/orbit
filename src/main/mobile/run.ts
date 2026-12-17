import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { isRecord } from '../../shared/guards'
import { isObserved } from '../../shared/outside'
import { isCliProvider, type AgentChoice, type Run } from '../../shared/types'
import type { ClaudeAdapter } from '../providers/claude/adapter'
import { heldElsewhere, sendInOrbit, type SessionsDeps } from '../sessions'
import { stmt } from '../store/db'
import { getRun, listOpenPendingForRun, openDelivery } from '../store/runs'
import type { RunSupervisor } from '../supervisor'

export interface Target {
  id: string
  nativeRef: string
  folder: string
}

export interface MobileDeps extends SessionsDeps {
  supervisor: SessionsDeps['supervisor'] & Pick<RunSupervisor, 'continueRun' | 'answer' | 'terminalHolds' | 'folderChangeBusy'>
  startingChoice?: () => AgentChoice
  claude: Pick<ClaudeAdapter, 'currentRequest'>
}

export function targetOf(run: Run, home = false): Target | undefined {
  if ((!home && run.provider !== 'claude') || !isCliProvider(run.provider) || run.origin !== 'orbit' || isObserved(run) || !run.nativeRef ||
      run.permissionProfile !== 'auto' || run.extraFolders.length || run.extraFoldersError ||
      run.stopping || run.stopUnfinished || !run.folder) return
  return { id: run.id, nativeRef: run.nativeRef, folder: run.folder }
}

export function selected(deps: MobileDeps, target: Target, run = getRun(deps.db, target.id), home = false) {
  const { db } = deps
  if (!run || targetOf(run, home)?.nativeRef !== target.nativeRef || run.folder !== target.folder ||
      heldElsewhere(deps, run) || deps.providerShown?.(run.provider) === false || !stmt(db, 'SELECT 1 FROM runs WHERE id = ? AND done_at IS NULL').get(run.id)) return
  return run
}

export const mobileTitle = (run: Run) => (run.sessionTitle || run.generatedTitle || run.title || 'Claude session').slice(0, 160)

// Fetch the exact input from the current Claude process. An id in the database
// alone cannot distinguish a cancelled approval from its replacement.
function approval({ db, claude }: MobileDeps, run: Run) {
  const open = listOpenPendingForRun(db, run.id)
  if (!open.length) return null
  const pending = open[0]
  if (open.length !== 1 || pending.kind !== 'approval') return
  if (run.provider !== 'claude') return
  const live = claude.currentRequest(run.id, pending.providerRequestId)
  const req = live?.request
  if (!live || req?.tool_name !== 'Bash' || !isRecord(req.input)) return
  const { command } = req.input
  if (typeof command !== 'string' || !command.trim() || command.length > 4096 ||
      /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(command) ||
      Object.keys(req.input).some(k => !['command', 'description', 'timeout'].includes(k))) return
  if (req.cwd && req.cwd !== run.folder) return
  const path = req.blocked_path
  if (path !== undefined && (typeof path !== 'string' || path.length > 2048)) return
  return { id: pending.id, generation: live.generation, command, path }
}

function snapshot(db: DatabaseSync, run: Run, ask: ReturnType<typeof approval>, busy: boolean) {
  const messages: string[] = []
  const roles: string[] = []
  const page = {
    status: 'ok', session: run.id, title: mobileTitle(run), messages, roles,
    folder: ask?.path ? run.folder + '\nRequested path: ' + ask.path : run.folder,
    ...(ask ? { command: ask.command, generation: ask.generation }
      : ask === undefined ? { blocked: 'Review this request on your Mac.' }
      : busy ? { blocked: 'Waiting for the Mac to finish.' } : {}),
  }
  let remaining = 64_000 - Buffer.byteLength(JSON.stringify(page))
  if (remaining < 0) return { status: 'denied' }
  const rows = stmt(db, `SELECT payload FROM events WHERE run_id = ? AND type = 'message' ORDER BY seq DESC LIMIT 12`)
  for (const row of rows.iterate(run.id)) {
    const { role, text } = JSON.parse(String(row.payload))
    if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string' || !text) continue
    const message = text.length > 6000 ? '…' + text.slice(-6000) : text
    remaining -= Buffer.byteLength(JSON.stringify(message)) + 24
    if (remaining < 0) break
    messages.unshift(message)
    roles.unshift(role)
  }
  return page
}

export function validMessage(text: unknown): text is string {
  return typeof text === 'string' && text.length <= 1000 && !!text.trim() && !/^[!/]/.test(text.trimStart()) && !text.includes('\0')
}

// Reserve the id before dispatch. If Orbit quits or loses a receipt in the
// middle of a write, the phone can look it up but never dispatch it again.
export function mobileRun(deps: MobileDeps, target: Target, peer: string, active: () => boolean, card?: string) {
  const { db, supervisor } = deps
  const current = () => active() ? selected(deps, target, undefined, !!card) : undefined
  const denied = { status: 'denied' }
  return async (sender: string, raw: unknown) => {
    if (sender !== peer || !isRecord(raw)) return denied
    const run = current()
    if (!run) return denied
    const { action, id: operation, text, generation } = raw
    const busy = run.status !== 'idle' || !!supervisor.folderChangeBusy(run.id) || !!openDelivery(db, run.id)
    const ask = approval(deps, run)
    const session = card ?? run.id
    if (action === 'read') {
      const page = snapshot(db, run, ask, busy)
      return page.status === 'ok' ? { ...page, session } : page
    }
    if (raw.session !== session || typeof operation !== 'string' || !operation || operation.length > 80) return denied
    const id = card ? card + ':' + operation : operation
    const hash = createHash('sha256').update(JSON.stringify([session, action, text, generation])).digest('hex')
    const prior = stmt(db, 'SELECT hash, status FROM mobile_receipts WHERE id = ?').get(id)
    if (action === 'receipt') return { status: prior ? String(prior.status) : 'missing' }
    if (prior) return { status: prior.hash === hash ? String(prior.status) : 'conflict' }
    if (action === 'reply') {
      if (!validMessage(text)) return { status: 'invalid' }
      if (ask !== null || busy) return { status: 'busy' }
    } else if (action === 'allow' || action === 'deny') {
      if (!ask || ask.generation !== generation) return { status: 'stale' }
    } else return { status: 'invalid' }
    stmt(db, "INSERT INTO mobile_receipts(id,hash,status) VALUES(?,?,'unknown')").run(id, hash)
    let status = 'unknown'
    try {
      if (action === 'reply') {
        const guard = Object.assign(() => {
          if (!current() || listOpenPendingForRun(db, run.id).length) throw new Error('Mobile session unavailable')
        }, { existingSessionOnly: true })
        await sendInOrbit(deps, run, { text: text as string, images: [] }, guard)
        status = 'accepted'
      } else if (ask) {
        const result = await supervisor.answer(ask.id, { kind: 'approval', decision: action === 'allow' ? 'accept' : 'decline' }, {
          generation: ask.generation,
          current: () => !!current() && approval(deps, run)?.generation === ask.generation,
        })
        status = result.ok ? 'answered' : 'stale'
      }
    } catch { /* Unknown delivery stays reserved. Never expose a provider error to the phone. */ }
    if (!active()) return denied
    stmt(db, 'UPDATE mobile_receipts SET status = ? WHERE id = ?').run(status, id)
    return { status }
  }
}
