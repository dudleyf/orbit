import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { mobileRun, targetOf } from '../../../src/main/mobile/run'
import { getRun } from '../../../src/main/store/runs'
import { ClaudeAdapter } from '../../../src/main/providers/claude/adapter'
import { claudeChildEnv } from '../../../src/main/providers/claude/binary'
import { noSkills } from '../providers/fakeAppServer'
import { waitUntil } from '../../processes'
import { helpers } from './helpers'
import { instruction, marker, pilot } from './host'

// Opt in explicitly. A pre-enrolled local Swift driver may send one fixed
// prompt and answer just that exact Bash request in a fresh temporary folder.
it('continues a real disposable Claude thread through the native client', async () => {
  const children = helpers()
  let closing = false
  const stopped: Promise<void>[] = []
  const agent = new ClaudeAdapter({
    injectSkills: noSkills,
    // Keep this process owned by the test even if it times out mid-approval.
    spawn(bin, args, cwd) {
      if (closing) throw new Error('Test ended before launch')
      const set = (flag: string, value: string) => {
        const index = args.indexOf(flag)
        if (index < 0) throw new Error('Missing Claude flag ' + flag)
        args[index + 1] = value
      }
      set('--permission-mode', 'manual')
      set('--settings', JSON.stringify({ permissions: { ask: ['Bash'] } }))
      args.push('--safe-mode', '--setting-sources', '', '--strict-mcp-config', '--tools', 'Bash', '--disable-slash-commands')
      const child = spawn(bin, args, { cwd, env: claudeChildEnv(), stdio: 'pipe' })
      stopped.push(new Promise(resolve => child.once('close', () => resolve())))
      return child
    },
  })
  let turns = 0
  let fail!: (reason: string) => void
  const failure = new Promise<string>(resolve => { fail = resolve })
  agent.onEvent((_, event) => {
    if (event.type === 'turn.completed') turns++
    if (event.type === 'run.failed') fail('Claude failed')
  })
  const starting = pilot(agent)
  onTestFinished(async () => {
    closing = true
    await children.dispose()
    await agent.dispose()
    await Promise.all(stopped)
    const host = await starting.catch(() => undefined)
    host?.dispose()
  })
  const h = await starting
  const phone = children.start('phone')
  const { key } = await phone.read()
  const gateway = children.start('gateway', { peer: key })
  phone.write((await gateway.read()).address)
  let connected = true
  let handle: ReturnType<typeof mobileRun> | undefined
  const send = async (request: object) => {
    phone.write(JSON.stringify(request))
    const frame = await Promise.race([
      gateway.read(),
      phone.done.then(() => { throw new Error('Phone exited before forwarding the request') }),
    ])
    expect(frame.peer).toBe(key)
    // The real writer is reachable only from the local driver for this fixed test.
    if (frame.request.action === 'reply') expect(frame.request.text).toBe(instruction)
    if (frame.request.action === 'allow') expect(h.snapshot().command).toBe(marker)
    gateway.write(JSON.stringify(await (handle ?? h.handle)(frame.peer, frame.request)))
    return phone.read()
  }
  expect((await send({ action: 'pair', text: h.invite() })).status).toBe('confirm')
  expect(h.confirm(key)).toBe(true)
  await waitUntil(() => expect(turns).toBe(1), failure)
  const target = targetOf(getRun(h.deps.db, h.runId)!)
  expect(target).toBeDefined()
  handle = mobileRun({ ...h.deps, claude: agent }, target!, key, () => connected)
  const { session, messages } = await send({ action: 'read' })
  expect(messages.at(-1)).toContain('READY')
  const reply = { action: 'reply', text: instruction, id: 'one', session }
  expect((await send(reply)).status).toBe('accepted')
  await waitUntil(() => expect(h.snapshot().command).toBe(marker), failure)
  const approval = await send({ action: 'read' })
  expect(approval.command).toBe(marker)
  const path = join(h.root, 'orbit-mobile.txt')
  expect(existsSync(path)).toBe(false)
  const allow = { action: 'allow', generation: approval.generation, id: 'two', session }
  expect((await send(allow)).status).toBe('answered')
  await waitUntil(() => expect(turns).toBe(2), failure)
  expect(statSync(path).size).toBe(0)
  expect((await send({ action: 'read' })).command).toBeUndefined()
  connected = false
  h.revoke()
  expect((await send(reply)).status).toBe('denied')
}, 120_000)
