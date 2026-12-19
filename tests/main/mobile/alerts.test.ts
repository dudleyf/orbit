// @vitest-environment node
import { createHash } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import { mobileAlerts } from '../../../src/main/mobile/alerts'
import { mobileSummary } from '../../../src/main/mobile/home'
import { appendEvent, createRun, getRun, setRunStatus } from '../../../src/main/store/runs'
import { pilot } from './host'

const hex = /^[0-9a-f]{64}$/

async function setup() {
  const h = await pilot()
  onTestFinished(h.dispose)
  const deps = { ...h.deps, claude: { currentRequest: () => undefined } }
  const alerts = mobileAlerts(deps, 'phone')
  return { ...h, deps, alerts, read: () => JSON.parse(alerts.summary().explore) }
}

it('returns only opaque status and keeps foreground links compatible and scoped to the original peer', async () => {
  const h = await setup()
  const [{ session }] = mobileSummary(h.deps)
  const run = getRun(h.deps.db, h.runId)!
  const { explore } = h.alerts.summary()
  const summary = JSON.parse(explore)
  const item = { key: expect.stringMatching(hex), state: 'idle', event: expect.stringMatching(hex),
    at: expect.any(Number) }
  expect(summary).toEqual({
    working: 0, needsYou: 0, completed: 1, failed: 0, items: [item],
    available: false, registeredDevice: false, registeredActivity: false, failedPush: false,
  })
  for (const privateValue of [session, run.id, run.folder, run.nativeRef!, run.title, 'Two checks failed']) {
    expect(explore).not.toContain(privateValue)
  }
  const key = createHash('sha256').update(JSON.stringify(['phone', session])).digest('hex')
  expect(summary.items[0].key).toBe(key)
  const foreground = h.alerts.foreground({ session: key, id: session })
  expect(foreground.session).toBe(session)
  expect(JSON.parse(foreground.explore)).toEqual({ ...summary, viewing: key })
  const other = mobileAlerts(h.deps, 'another phone')
  expect(other.foreground({ session: key }).session).toBeUndefined()
  expect(JSON.parse(other.summary().explore).items[0].key).not.toBe(key)
  expect(mobileAlerts(h.deps, 'phone').summary()).toEqual(h.alerts.summary())
})

it('advances events across an unseen complete turn and consecutive questions', async () => {
  const h = await setup()
  const initial = h.read().items[0]
  h.agent.emit(h.runId, { type: 'turn.started' })
  h.agent.emit(h.runId, { type: 'turn.completed' })
  const completed = h.read().items[0]
  expect(completed).toMatchObject({ key: initial.key, state: 'idle' })
  expect(completed.event).not.toBe(initial.event)

  const question = (providerRequestId: string) => ({ type: 'request.opened' as const, kind: 'question' as const,
    prompt: { text: 'Private question' }, providerRequestId })
  h.agent.emit(h.runId, question('first-question'))
  const first = h.read().items[0]
  expect(first).toMatchObject({ key: initial.key, state: 'needsYou' })
  h.agent.emit(h.runId, { type: 'request.closed', providerRequestId: 'first-question' })
  h.agent.emit(h.runId, question('second-question'))
  const second = h.read().items[0]
  expect(second).toMatchObject({ key: initial.key, state: 'needsYou' })
  expect(second.event).not.toBe(first.event)
  h.agent.emit(h.runId, { type: 'heartbeat' })
  expect(h.read().items[0]).toEqual(second)
  expect(h.alerts.summary().explore).not.toMatch(/Private question|first-question|second-question/)
})

it('uses the first completion time per turn and distinguishes later turns between samples', async () => {
  const h = await setup()
  const { db } = h.deps
  const clock = vi.spyOn(Date, 'now')
  try {
    clock.mockReturnValue(1_765_000_000_111)
    h.agent.emit(h.runId, { type: 'turn.started' })
    h.agent.emit(h.runId, { type: 'turn.completed' })
    const completed = h.read().items[0]
    expect(completed).toMatchObject({ state: 'idle', at: 1_765_000_000_111 })

    clock.mockReturnValue(1_765_000_000_222)
    h.agent.emit(h.runId, { type: 'turn.completed' })
    expect(h.read().items[0]).toEqual(completed)

    // A new send also identifies a turn if it ends before a provider start is stored.
    clock.mockReturnValue(1_765_000_000_333)
    appendEvent(db, h.runId, { type: 'message', role: 'user', text: 'Private send', final: true })
    h.agent.emit(h.runId, { type: 'turn.completed' })
    h.agent.emit(h.runId, { type: 'turn.started' })
    h.agent.emit(h.runId, { type: 'turn.completed' })
    const later = h.read().items[0]
    expect(later).toMatchObject({ key: completed.key, state: 'idle', at: 1_765_000_000_333 })
    expect(later.event).not.toBe(completed.event)

    appendEvent(db, h.runId, { type: 'message', role: 'user', text: 'Private send again', final: true })
    h.agent.emit(h.runId, { type: 'turn.completed' })
    expect(h.read().items[0]).toMatchObject({ key: completed.key, at: later.at })
    expect(h.read().items[0].event).not.toBe(later.event)
  } finally { clock.mockRestore() }
})

it('reports actual replay times on unseen terminal cards and omits unknown replay times', async () => {
  const h = await setup()
  const actual = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
  h.agent.emit(h.runId, { type: 'turn.started', replayed: true })
  h.agent.emit(h.runId, { type: 'turn.completed', completedAt: actual, replayed: true })
  expect(h.read().items[0]).toMatchObject({ state: 'idle', at: Date.parse(actual) })
  h.agent.emit(h.runId, { type: 'turn.started', replayed: true })
  h.agent.emit(h.runId, { type: 'turn.completed', replayed: true })
  expect(h.read().items[0]).not.toHaveProperty('at')
  h.agent.emit(h.runId, { type: 'turn.started', replayed: true })
  h.agent.emit(h.runId, { type: 'run.failed', completedAt: actual, message: 'Private failure', replayed: true })
  expect(h.read().items[0]).toMatchObject({ state: 'failed', at: Date.parse(actual) })
  expect(h.alerts.summary().explore).not.toContain('Private failure')

  const { db } = h.deps
  setRunStatus(db, h.runId, 'running', { allowTerminal: true })
  h.agent.emit(h.runId, { type: 'turn.started', replayed: true })
  h.agent.emit(h.runId, { type: 'run.failed', message: 'Private failure without time', replayed: true })
  expect(h.read().items[0]).toMatchObject({ state: 'failed' })
  expect(h.read().items[0]).not.toHaveProperty('at')
  setRunStatus(db, h.runId, 'running', { allowTerminal: true })
  h.agent.emit(h.runId, { type: 'turn.started' })
  setRunStatus(db, h.runId, 'failed')
  expect(h.read().items[0]).toMatchObject({ state: 'failed', at: Date.parse(getRun(db, h.runId)!.endedAt!) })
})

it('advances for a new request or turn without re-alerting when one of two requests closes', async () => {
  const h = await setup()
  const open = (providerRequestId: string) => h.agent.emit(h.runId,
    { type: 'request.opened', kind: 'approval', prompt: {}, providerRequestId })
  const close = (providerRequestId: string) => h.agent.emit(h.runId, { type: 'request.closed', providerRequestId })
  h.agent.emit(h.runId, { type: 'turn.started' })
  open('old')
  const first = h.read().items[0]
  open('transient')
  close('transient')
  expect(h.read().items[0]).toEqual(first)
  open('new')
  const both = h.read().items[0]
  expect(both).toMatchObject({ key: first.key, state: 'needsYou' })
  expect(both.event).not.toBe(first.event)
  open('old')
  expect(h.read().items[0]).toEqual(both)
  close('new')
  expect(h.read().items[0]).toEqual(both)
  h.agent.emit(h.runId, { type: 'turn.started' })
  expect(h.read().items[0]).toMatchObject({ key: first.key, state: 'needsYou' })
  expect(h.read().items[0].event).not.toBe(both.event)
})

it('caps item count and reply size while counting every eligible card and keeping active cards visible', async () => {
  const h = await setup()
  const { db } = h.deps
  const card = (nativeRef: string, status: 'running' | 'idle' | 'failed') => createRun(db, {
    instruction: 'Private '.repeat(1000), provider: 'claude', model: 'test', effort: null,
    fast: false, permissionProfile: 'auto', folder: h.root, nativeRef, status,
  })
  const busy = card('active', 'running')
  db.prepare('UPDATE runs SET last_event_at = 1 WHERE id = ?').run(busy.id)
  const failed = card('failed', 'failed')
  appendEvent(db, failed.id, { type: 'run.failed', message: 'Private failure' })
  for (let i = 0; i < 201; i++) {
    const ended = card('idle-' + i, 'idle')
    appendEvent(db, ended.id, { type: 'turn.completed' })
  }
  const session = mobileSummary(h.deps).find(card => card.session.startsWith(busy.id + ':'))!.session
  const result = h.alerts.foreground({ id: session })
  const { items, viewing, ...counts } = JSON.parse(result.explore)
  expect(counts).toMatchObject({ working: 1, needsYou: 0, completed: 202, failed: 1 })
  expect(items).toHaveLength(200)
  expect(items[0]).toMatchObject({ key: viewing, state: 'working' })
  expect(items.slice(1).every((item: { at?: number }) => typeof item.at === 'number')).toBe(true)
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(64 * 1024)
})
