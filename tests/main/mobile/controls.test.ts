// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { CliProvider, NormalizedEvent } from '../../../src/shared/types'
import { macOSBlocks } from '../../../src/main/folderGrant'
import { mobileHome } from '../../../src/main/mobile/home'
import { mobileRun, targetOf, type MobileDeps } from '../../../src/main/mobile/run'
import { FakeAdapter } from '../../../src/main/providers/fake'
import { openDb } from '../../../src/main/store/db'
import { getRun, setRunDone } from '../../../src/main/store/runs'
import { RunSupervisor } from '../../../src/main/supervisor'
import { msg } from '../helpers'

class BoundFake extends FakeAdapter {
  private turn?: string
  private deliveries = new Map<string, { request: unknown; generation: string }>()

  override emit(id: string, event: NormalizedEvent) {
    if (event.type === 'turn.started') this.turn = event.turnId
    else if (event.type === 'turn.completed') this.turn = undefined
    else if (event.type === 'request.opened') {
      this.deliveries.set(event.providerRequestId, { request: event.prompt, generation: randomUUID() })
    } else if (event.type === 'request.closed') this.deliveries.delete(event.providerRequestId)
    super.emit(id, event)
  }

  currentRequest(_id: string, key: string) { return this.deliveries.get(key) }
  currentStopTurn(_id: string, _ref: string) { return this.turn }
  async interruptCurrentTurn(id: string, _ref: string, turn: string, beforeWrite: () => void) {
    if (this.turn !== turn) return false
    beforeWrite()
    await this.interrupt(id)
    return true
  }
}

async function setup(provider: CliProvider = 'codex') {
  const root = mkdtempSync('/private/tmp/orbit721-controls-test-')
  vi.stubEnv('ORBIT_HOME', root)
  const db = openDb(join(root, 'state.db'))
  let active = true
  let interactive = true
  onTestFinished(() => {
    active = false
    db.close()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })
  const agents = {
    codex: new BoundFake('codex'), claude: new FakeAdapter('claude'),
    gemini: new BoundFake('gemini'), dot: new FakeAdapter('dot'),
  }
  const agent = agents[provider]
  const supervisor = new RunSupervisor(db, agents, () => {})
  const run = await supervisor.startRun(provider, msg('Check the totals'), { folder: root })
  const deps: MobileDeps = { db, supervisor, home: root, sources: [], folderChecks: macOSBlocks(),
    interactive: () => interactive, claude: { currentRequest: () => undefined }, codex: agents.codex, gemini: agents.gemini }
  const emit = (event: NormalizedEvent) => agent.emit(run.id, event)
  emit({ type: 'turn.started', turnId: 'turn-a' })
  const target = targetOf(run, true)!
  const card = 'opaque-card'
  const send = (raw: object, peer = 'phone') => mobileRun(deps, target, 'phone', () => active, card)(peer, { session: card, ...raw })
  const read = async () => {
    const result = await send({ action: 'read' })
    if (!('controls' in result) || !result.controls) throw new Error('Missing active turn controls')
    return result.controls.generation
  }
  const home = mobileHome(deps, 'phone', () => active)
  return { run, deps, agent, emit, send, read, target, root, supervisor, home,
    optOut: () => { interactive = false }, revoke: () => { active = false } }
}

it('requires an opted-in Home card, an authenticated peer and the same confirmed turn to stop', async () => {
  const h = await setup()
  const generation = await h.read()
  const request = { action: 'stop', id: 'stop', generation, confirmed: true }
  expect(await h.send(request, 'stranger')).toEqual({ status: 'denied' })
  const single = mobileRun(h.deps, h.target, 'phone', () => true)
  expect(await single('phone', { ...request, session: h.run.id })).toEqual({ status: 'denied' })
  expect(await single('phone', { action: 'read' })).not.toHaveProperty('controls')
  expect(await h.send({ ...request, confirmed: false })).toEqual({ status: 'invalid' })
  h.emit({ type: 'turn.completed' })
  h.emit({ type: 'turn.started', turnId: 'turn-b' })
  expect(await h.send(request)).toEqual({ status: 'stale' })
  const fresh = { ...request, generation: await h.read() }
  expect(await h.send(fresh)).toEqual({ status: 'stopRequested' })
  expect(await h.send(fresh)).toEqual({ status: 'stopRequested' })
  expect(await h.send({ ...fresh, confirmed: false })).toEqual({ status: 'conflict' })
  expect(h.agent.callsOf('interrupt')).toHaveLength(1)
  h.optOut()
  expect(await h.send({ ...fresh, id: 'another' })).toEqual({ status: 'denied' })
})

it('queues a single text follow-up behind the named turn and tracks final delivery', async () => {
  const h = await setup()
  const request = { action: 'queue', id: 'queue', generation: await h.read(), text: 'Check another total' }
  expect(await h.send({ ...request, images: [] })).toEqual({ status: 'invalid' })
  expect(await h.send({ ...request, padding: 'x'.repeat(8192) })).toEqual({ status: 'invalid' })
  expect(await h.send(request)).toEqual({ status: 'queued' })
  expect(await h.send(request)).toEqual({ status: 'queued' })
  expect(await h.send({ ...request, id: 'second' })).toEqual({ status: 'busy' })
  expect(h.agent.callsOf('send')).toHaveLength(0)
  h.emit({ type: 'turn.completed' })
  await vi.waitFor(async () => expect(await h.send({ action: 'receipt', id: request.id })).toEqual({ status: 'accepted' }))
  expect(h.agent.callsOf('send')).toEqual([{ method: 'send', runId: h.run.id, text: request.text }])
})

it('does not reuse a later controls grant for a waiting follow-up', async () => {
  const h = await setup()
  let revision = 1
  h.deps.controlRevision = () => revision
  const generation = await h.read()
  expect(await h.send({ action: 'queue', id: 'old', generation, text: 'Old grant' })).toEqual({ status: 'queued' })
  revision += 2
  h.emit({ type: 'turn.completed' })
  await vi.waitFor(async () => expect(await h.send({ action: 'receipt', id: 'old' })).toEqual({ status: 'dropped' }))
  expect(h.agent.callsOf('send')).toHaveLength(0)
})

it.each(['stop', 'opt-out', 'replacement'] as const)('drops a queued follow-up after %s', async reason => {
  const h = await setup()
  const generation = await h.read()
  expect(await h.send({ action: 'queue', id: 'queue', generation, text: 'Check totals' })).toEqual({ status: 'queued' })
  if (reason === 'stop') {
    expect(await h.send({ action: 'stop', id: 'stop', generation, confirmed: true })).toEqual({ status: 'stopRequested' })
  } else {
    h.emit({ type: 'turn.completed' })
    if (reason === 'opt-out') h.optOut()
    else h.emit({ type: 'turn.started', turnId: 'turn-b' })
  }
  await vi.waitFor(async () => expect(await h.send({ action: 'receipt', id: 'queue' })).toEqual({ status: 'dropped' }))
  expect(h.agent.callsOf('send')).toHaveLength(0)
})

it('rechecks the turn and authorization in the strict native steer and reserves uncertain delivery', async () => {
  const h = await setup()
  const generation = await h.read()
  const input = { action: 'steer', id: 'steer', generation, text: 'Focus on the first result' }
  expect(await h.send(input)).toEqual({ status: 'stale' })
  const send = vi.fn<NonNullable<MobileDeps['steer']>['send']>(async (_id, _params, current) => {
    expect(current()).toBe(true)
    throw new Error('No provider receipt')
  })
  h.deps.steer = { current: (_id, _ref, turn) => turn === 'turn-a', send }
  expect(await h.send(input)).toEqual({ status: 'unknown' })
  expect(await h.send(input)).toEqual({ status: 'unknown' })
  expect(send).toHaveBeenCalledTimes(1)
  send.mockResolvedValueOnce({ turnId: 'turn-a' })
  const accepted = { ...input, id: 'accepted' }
  expect(await h.send(accepted)).toEqual({ status: 'accepted' })
  expect(await h.send(accepted)).toEqual({ status: 'accepted' })
  expect(await h.send({ action: 'read' })).toMatchObject({ messages: ['Check the totals', input.text] })
  send.mockImplementationOnce(async (_id, params, current) => {
    h.revoke()
    return current() ? { turnId: params.expectedTurnId } : undefined
  })
  expect(await h.send({ ...input, id: 'revoked' })).toEqual({ status: 'denied' })
  expect(send).toHaveBeenLastCalledWith(h.run.id, {
    threadId: h.run.nativeRef, expectedTurnId: 'turn-a',
    input: [expect.objectContaining({ type: 'text', text: input.text })],
  }, expect.any(Function))
  expect(h.agent.callsOf('send')).toHaveLength(0)
})

it.each(['decline', 'cancel'])('binds the offered %s decision to the exact mobile request', async (negativeDecision) => {
  const h = await setup()
  const prompt = { method: 'item/commandExecution/requestApproval', params: {
    threadId: h.run.nativeRef, itemId: 'command', turnId: 'turn-a', command: 'pwd', cwd: h.root,
    availableDecisions: ['acceptForSession', negativeDecision],
  } }
  const providerRequestId = h.run.nativeRef + ':command'
  const open = () => h.emit({ type: 'request.opened', providerRequestId, kind: 'approval', prompt })
  open()
  const first = await h.send({ action: 'read' })
  if (!('prompt' in first) || !first.prompt) throw new Error('Missing approval')
  expect(first.prompt).toMatchObject({ kind: 'approval', allow: false, deny: true })
  const request = { action: 'denyRequest', id: 'decision', generation: first.prompt.generation }
  expect(await h.send({ ...request, action: 'allowOnce' })).toEqual({ status: 'invalid' })
  expect(await h.send({ ...request, action: 'acceptForSession' })).toEqual({ status: 'invalid' })
  h.emit({ type: 'request.closed', providerRequestId })
  open()
  expect(await h.send(request)).toEqual({ status: 'stale' })
  const second = await h.send({ action: 'read' })
  if (!('prompt' in second) || !second.prompt) throw new Error('Missing replacement approval')
  const fresh = { ...request, generation: second.prompt.generation }
  expect(await Promise.all([h.send(fresh), h.send(fresh)])).toContainEqual({ status: 'answered' })
  expect(await h.send(fresh)).toEqual({ status: 'answered' })
  expect(h.agent.callsOf('answer')).toMatchObject([{ answer: { kind: 'approval', decision: 'decline' } }])
})

it('answers only the visible options of the current provider question', async () => {
  const h = await setup()
  const providerRequestId = h.run.nativeRef + ':question'
  const params = {
    threadId: h.run.nativeRef, turnId: 'turn-a', itemId: 'question',
    questions: [{ id: 'native-key', question: 'Which total?', options: [{ label: 'Net' }, { label: 'Gross' }] }],
  }
  h.emit({ type: 'request.opened', providerRequestId, kind: 'question', prompt: { method: 'item/tool/requestUserInput', params } })
  const page = await h.send({ action: 'read' })
  if (!('prompt' in page) || !page.prompt) throw new Error('Missing question')
  expect(page.prompt).toMatchObject({ kind: 'question', questions: [{ text: 'Which total?' }] })
  expect(JSON.stringify(page.prompt)).not.toContain('native-key')
  const request = { action: 'answer', id: 'choice', generation: page.prompt.generation }
  expect(await h.send({ ...request, answers: [{ choices: [2], text: '' }] })).toEqual({ status: 'invalid' })
  expect(await h.send({ ...request, answers: [{ choices: [], text: 'Other' }] })).toEqual({ status: 'invalid' })
  expect(await h.send({ ...request, answers: [{ choices: [0, 1], text: '' }] })).toEqual({ status: 'invalid' })
  expect(await h.send({ ...request, answers: [{ choices: [1], text: '' }] })).toEqual({ status: 'answered' })
  expect(h.agent.callsOf('answer')).toMatchObject([{ answer: { kind: 'question', answers: { 'native-key': 'Gross' } } }])
})

it('rechecks Claude question generation and opt-in after the phone confirms', async () => {
  const h = await setup('claude')
  const request = { subtype: 'can_use_tool' as const, tool_name: 'AskUserQuestion', input: {
    questions: [{ question: 'Which reports?', multiSelect: true, options: [{ label: 'Daily' }, { label: 'Weekly' }] }],
  } }
  let generation = 'original'
  h.deps.claude.currentRequest = () => ({ request, generation })
  h.emit({ type: 'request.opened', providerRequestId: 'question', kind: 'question', prompt: request })
  const read = async () => {
    const page = await h.send({ action: 'read' })
    if (!('prompt' in page) || !page.prompt) throw new Error('Missing question')
    return page.prompt.generation
  }
  const answer = { action: 'answer', id: 'answer', generation: await read(),
    answers: [{ choices: [0, 1], text: 'Monthly' }] }
  generation = 'replacement'
  expect(await h.send(answer)).toEqual({ status: 'stale' })
  const send = h.deps.supervisor.answer.bind(h.deps.supervisor)
  h.deps.supervisor.answer = async (...args) => {
    h.optOut()
    return send(...args)
  }
  expect(await h.send({ ...answer, generation: await read() })).toEqual({ status: 'stale' })
  expect(h.agent.callsOf('answer')).toHaveLength(0)
})

it('does not widen a Gemini approval beyond its allow-once option', async () => {
  const h = await setup('gemini')
  const open = (options: object[]) => h.emit({ type: 'request.opened', providerRequestId: 'g1:7', kind: 'approval',
    prompt: { method: 'session/request_permission', params: { sessionId: h.run.nativeRef, options,
      toolCall: { kind: 'execute', rawInput: { CommandLine: 'pwd' } } } } })
  const read = async () => {
    const page = await h.send({ action: 'read' })
    if (!('prompt' in page) || !page.prompt) throw new Error('Missing approval')
    return page.prompt
  }
  open([{ optionId: 'always', kind: 'allow_always' }])
  const first = await read()
  expect(first).toMatchObject({ kind: 'approval', allow: false, deny: true })
  open([{ optionId: 'once', kind: 'allow_once' }])
  const second = await read()
  expect(second).toMatchObject({ kind: 'approval', allow: true })
  expect(second.generation).not.toBe(first.generation)
  expect(await h.send({ action: 'allowOnce', id: 'allow', generation: second.generation })).toEqual({ status: 'answered' })
  expect(h.agent.callsOf('answer')).toMatchObject([{ answer: { kind: 'approval', decision: 'accept' } }])
})

it.each(['turn replacement', 'Mac opt-out', 'pairing revocation'] as const)('refuses a Stop after %s during takeBack', async reason => {
  const h = await setup()
  const generation = await h.read()
  const handoff = h.supervisor as unknown as { takeBack(): Promise<void> }
  const prepare = vi.spyOn(handoff, 'takeBack').mockImplementationOnce(async () => {
    await Promise.resolve()
    if (reason === 'turn replacement') {
      h.emit({ type: 'turn.completed' })
      h.emit({ type: 'turn.started', turnId: 'turn-b' })
    } else if (reason === 'Mac opt-out') h.optOut()
    else h.revoke()
  })
  expect(await h.send({ action: 'stop', id: 'stop', generation, confirmed: true }))
    .toEqual({ status: reason === 'pairing revocation' ? 'denied' : 'stale' })
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(h.agent.callsOf('interrupt')).toHaveLength(0)
  expect(getRun(h.deps.db, h.run.id)).toMatchObject({ status: 'running' })
  expect(getRun(h.deps.db, h.run.id)?.stopping).toBeUndefined()
})

it('keeps a dropped follow-up receipt accessible after archiving its card', async () => {
  const h = await setup()
  const board = await h.home('phone', { action: 'read' })
  if (!('cards' in board) || !Array.isArray(board.cards)) throw new Error('Missing Home cards')
  const session = board.cards[0]!.session
  const page = await h.home('phone', { action: 'read', session }) as { controls?: { generation: string } }
  const queue = { session, action: 'queue', id: 'recover', generation: page.controls?.generation, text: 'Recover this draft' }
  expect(await h.home('phone', queue)).toEqual({ status: 'queued' })
  setRunDone(h.deps.db, h.run.id, true)
  expect(await h.home('phone', { action: 'read', session })).toEqual({ status: 'unavailable' })
  expect(await h.home('phone', queue)).toEqual({ status: 'unavailable' })
  const receipt = { action: 'receipt', session, id: queue.id }
  expect(await h.home('stranger', receipt)).toEqual({ status: 'denied' })
  await vi.waitFor(async () => expect(await h.home('phone', receipt)).toEqual({ status: 'dropped' }), { timeout: 2500 })
  expect(await h.home('phone', { ...receipt, session: session + ':recover' })).toEqual({ status: 'denied' })
  expect(await h.home('phone', { ...receipt, id: 'other' })).toEqual({ status: 'missing' })
  expect(h.agent.callsOf('send')).toHaveLength(0)
  h.revoke()
  expect(await h.home('phone', receipt)).toEqual({ status: 'denied' })
})
