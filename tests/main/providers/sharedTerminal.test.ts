// @vitest-environment node
import { once } from 'node:events'
import { chmodSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { expect, it } from 'vitest'
import { ticketContext } from '../../../src/main/providers/codex/adapter'
import { sharedCodex } from '../../../src/main/providers/codex/sharedTerminal'
import { shortOrbitHome } from '../../processes'

it('only submits native input to a verified loaded terminal, on the current turn, without resuming it', async () => {
  const home = shortOrbitHome()
  const dir = join(home, 'app-server-control')
  const path = join(dir, 'app-server-control.sock')
  mkdirSync(dir, { mode: 0o700 })
  const http = createServer()
  const ws = new WebSocketServer({ server: http })
  const calls: string[] = []
  const sends: unknown[] = []
  const thread = { id: 'abc', originator: 'codex-tui', source: 'vscode', status: { type: 'idle', activeFlags: [] as string[] }, canAcceptDirectInput: true }
  let refuse = false
  let consumed = false
  ws.on('connection', (client) => client.on('message', (frame) => {
    const { method, id, params } = JSON.parse(frame.toString())
    if (id == null) return
    calls.push(method)
    const results: Record<string, unknown> = {
      initialize: {},
      'thread/loaded/list': { data: ['abc'], nextCursor: null },
      'thread/read': { thread },
      'thread/queue/list': { data: consumed ? [] : sends.slice(0, 1), nextCursor: null },
      'thread/turns/list': { data: [{ id: 'turn', status: 'inProgress' }] },
      'thread/queue/add': { queuedSubmission: { clientUserMessageId: params.clientUserMessageId } },
      'turn/steer': { turnId: 'turn' },
    }
    if (method.startsWith('turn/') || method === 'thread/queue/add') sends.push(params)
    const error = refuse && method === 'turn/steer'
    client.send(JSON.stringify(error ? { id, error: { code: -32600, message: 'Turn ended' } } : { id, result: results[method] }))
  }))
  const terminal = sharedCodex(() => home)
  const message = { text: 'hello', images: [] }
  try {
    http.listen(path)
    await once(http, 'listening')
    expect(await terminal.socket('abc')).toMatch(/app-server-control\.sock$/)
    expect(await terminal.send('other', message)).toBe(false)
    expect(await terminal.send('abc', message)).toBe(true)
    expect(sends[0]).toEqual({ threadId: 'abc', input: [{ type: 'text', text: 'hello', text_elements: [] }, ticketContext], clientUserMessageId: expect.any(String) })
    expect(await terminal.state('abc')).toBe('idle')
    expect(terminal.queued?.('abc')).toMatchObject([{ text: 'hello' }])
    consumed = true
    expect(await terminal.state('abc')).toBe('idle')
    expect(terminal.queued?.('abc')).toEqual([])
    thread.status.type = 'active'
    expect(await terminal.send('abc', message)).toBe(true)
    expect(sends[1]).toMatchObject({ threadId: 'abc', expectedTurnId: 'turn' })
    refuse = true
    await expect(terminal.send('abc', message)).rejects.toThrow(/Turn ended/)
    thread.status.activeFlags = ['waitingOnUserInput']
    await expect(terminal.send('abc', message)).rejects.toThrow(/pending request/)
    thread.canAcceptDirectInput = false
    await expect(terminal.send('abc', message)).rejects.toThrow(/session changed/)
    chmodSync(dir, 0o755)
    expect(await terminal.state('abc')).toBe('readonly')
    await expect(terminal.send('abc', message)).rejects.toThrow(/session changed/)
    chmodSync(dir, 0o700)
    thread.originator = 'Codex Desktop'
    expect(await terminal.state('abc')).toBeNull()
    chmodSync(dir, 0o755)
    expect(await terminal.socket('abc')).toBeNull()
    expect(calls.filter(c => c.startsWith('turn/') || c === 'thread/queue/add')).toEqual(['thread/queue/add', 'turn/steer', 'turn/steer'])
    expect(calls).not.toContain('thread/resume')
  } finally {
    ws.close()
    http.close()
    rmSync(home, { recursive: true, force: true })
  }
})
