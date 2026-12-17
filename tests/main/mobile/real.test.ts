// @vitest-environment node
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MobileHost } from '../../../src/main/mobile/host'
import { mobileRun, targetOf } from '../../../src/main/mobile/run'
import { getRun, setNativeRef } from '../../../src/main/store/runs'
import { pilot } from './host'

async function fixture() {
  const h = await pilot()
  onTestFinished(() => h.dispose())
  const session = h.runId
  const target = targetOf(getRun(h.deps.db, session)!)!
  let active = true
  const request = { subtype: 'can_use_tool' as const, tool_name: 'Bash', input: { command: 'npm test' } }
  const live = { request, generation: 'first' }
  const deps = { ...h.deps, claude: { currentRequest: () => live } }
  const open = () => mobileRun(deps, target, 'peer', () => active)
  const handle = open()
  const send = (request: object) => handle('peer', request)
  const reply = { action: 'reply', text: 'Run the checks', id: 'one', session }
  return { ...h, deps, target, session, open, handle, send, reply, live, revoke: () => { active = false } }
}

it('pins the native session and peer, rejects commands and deduplicates across host restarts', async () => {
  const h = await fixture()
  expect((await h.handle('other', { action: 'read' })).status).toBe('denied')
  expect((await h.send({ ...h.reply, session: 'other' })).status).toBe('denied')
  for (const text of [' ', '  /new', ' !run', 'a'.repeat(1001)]) {
    expect((await h.send({ ...h.reply, text })).status).toBe('invalid')
  }
  expect(await h.send(h.reply)).toEqual({ status: 'accepted' })
  const receipt = { action: 'receipt', session: h.session, id: h.reply.id }
  expect((await h.open()('peer', receipt)).status).toBe('accepted')
  expect((await h.handle('other', receipt)).status).toBe('denied')
  expect((await h.send({ ...receipt, id: 'missing' })).status).toBe('missing')
  expect(await h.open()('peer', h.reply)).toEqual({ status: 'accepted' })
  expect((await h.send({ ...h.reply, text: 'changed' })).status).toBe('conflict')
  expect(h.agent.callsOf('send')).toHaveLength(1)
  setNativeRef(h.deps.db, h.session, 'replaced')
  expect((await h.send({ action: 'read' })).status).toBe('denied')
})

it('rejects stale and unsupported approvals and never repeats a decision', async () => {
  const h = await fixture()
  await h.send(h.reply)
  h.agent.emit(h.session, { type: 'request.opened', kind: 'approval', providerRequestId: 'test', prompt: h.live.request })
  const decision = { action: 'deny', session: h.session, generation: 'first', id: 'two' }
  expect(await h.send({ action: 'read' })).toMatchObject({ command: 'npm test', generation: 'first' })
  h.live.request.tool_name = 'Write'
  expect(await h.send({ action: 'read' })).toMatchObject({ blocked: expect.any(String) })
  expect((await h.send(decision)).status).toBe('stale')
  h.live.request.tool_name = 'Bash'
  h.live.generation = 'second'
  expect((await h.send(decision)).status).toBe('stale')
  decision.generation = 'second'
  expect((await h.send(decision)).status).toBe('answered')
  expect((await h.open()('peer', decision)).status).toBe('answered')
  expect(h.agent.callsOf('answer').map(c => c.answer)).toEqual([{ kind: 'approval', decision: 'decline' }])
})

it('rechecks access immediately before delivery and keeps uncertain writes reserved', async () => {
  const h = await fixture()
  h.agent.beforeResume = async () => h.revoke()
  const images = [{ mediaType: 'text/plain', name: 'keep.txt', data: 'dGVzdA==' }]
  expect((await h.send({ ...h.reply, images })).status).toBe('denied')
  expect(h.agent.callsOf('send')).toHaveLength(0)
  // The message was recorded before resume. Its saved attachment still belongs to that record.
  expect(await readdir(join(h.root, 'attachments'))).toHaveLength(1)
  expect(h.deps.db.prepare('SELECT status FROM mobile_receipts').get()?.status).toBe('unknown')
})

it('validates mobile uploads before reserving a receipt or reading any Mac file', async () => {
  const h = await fixture()
  const file = { mediaType: 'text/plain', name: '/phone/folder/report.txt', data: 'dGVzdA==' }
  for (const images of [
    [{ mediaType: 'text/plain', path: '/private/host.txt' }],
    [{ ...file, path: '/private/host.txt' }],
    [{ ...file, data: 'bad!!' }],
    [{ ...file, mediaType: 'image/png', data: '' }],
    [{ ...file, mediaType: 'application/pdf' }],
    [{ mediaType: 'image/png', data: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64') }],
    [file, { ...file, data: Buffer.alloc(10 * 1024 * 1024).toString('base64') }],
    Array.from({ length: 11 }, () => file),
  ]) {
    expect(await h.send({ ...h.reply, images })).toEqual({ status: 'invalid' })
  }
  expect(await h.handle('elsewhere', { ...h.reply, images: [file] })).toEqual({ status: 'denied' })
  expect(await h.send({ ...h.reply, text: '/command', images: [file] })).toEqual({ status: 'invalid' })
  expect(h.agent.callsOf('send')).toHaveLength(0)
  await expect(readdir(join(h.root, 'attachments'))).rejects.toHaveProperty('code', 'ENOENT')
  const request = { ...h.reply, text: '', images: [file] }
  expect(await h.send(request)).toEqual({ status: 'accepted' })
  expect(await h.open()('peer', request)).toEqual({ status: 'accepted' })
  const [send] = h.agent.callsOf('send')
  expect(send?.images).toMatchObject([{ name: 'report.txt', mediaType: 'text/plain' }])
  expect(await readFile(send!.images![0]!.path, 'utf8')).toBe('test')
  expect(h.agent.callsOf('send')).toHaveLength(1)
  h.agent.emit(h.session, { type: 'turn.completed' })
  const first = await h.send({ action: 'read' })
  expect(first).toMatchObject({ lastMessage: expect.any(String) })
  expect(await h.send({ ...request, id: 'two' })).toEqual({ status: 'accepted' })
  const second = await h.send({ action: 'read' })
  expect(second).toMatchObject({ lastMessage: expect.any(String), messages: [expect.any(String), expect.any(String), '', ''] })
  expect(second).not.toMatchObject({ lastMessage: 'lastMessage' in first ? first.lastMessage : undefined })
})

it('bounds assistant formatting in snapshots while leaving the original text available to copy', async () => {
  const h = await fixture()
  const rich = '# Heading\n\n3. Outer\n   - **nested**\n\n> Quote\n\n| Col | Value |\n| --- | :---: |\n| a | `b` |\n\n```ts\nx()\n```\n\n<script>alert(1)</script> [Web](https://example.test)'
  h.agent.emit(h.session, { type: 'message', role: 'assistant', text: rich, final: true })
  const page = await h.send({ action: 'read' })
  expect(page).toMatchObject({ messages: [expect.any(String), expect.any(String), rich],
    details: [null, expect.any(Object), { markdown: [
      { t: 'h', level: 1 }, { t: 'list', start: 3, items: [[{ t: 'p' }, { t: 'list' }]] }, { t: 'quote' },
      { t: 'table', align: [null, 'center'] }, { t: 'code', lang: 'ts', v: 'x()' },
      { t: 'p', c: [{ t: 'text', v: '<script>alert(1)</script> ' }, { t: 'link', href: 'https://example.test' }] },
    ] }] })
  const wideTable = 'a|'.repeat(300) + '\n' + '-|'.repeat(300) + ('\nx|').repeat(500)
  h.agent.emit(h.session, { type: 'message', role: 'assistant', text: wideTable, final: true })
  expect(await h.send({ action: 'read' })).toMatchObject({
    messages: [expect.any(String), expect.any(String), rich, wideTable],
    details: [null, expect.any(Object), expect.any(Object), null],
  })
  for (let i = 0; i < 12; i++) {
    h.agent.emit(h.session, { type: 'message', role: 'assistant', text: '**a** '.repeat(1_000) + i, final: true })
  }
  const bounded = await h.send({ action: 'read' })
  expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThan(64_000)
  if (!('messages' in bounded && 'roles' in bounded && 'details' in bounded) ||
      !Array.isArray(bounded.messages) || !Array.isArray(bounded.roles) || !Array.isArray(bounded.details)) throw new Error('Missing thread')
  expect(bounded.messages).toHaveLength(bounded.roles.length)
  expect(bounded.messages).toHaveLength(bounded.details.length)
})

it('keeps the newest text and aligns the cut to a Markdown block outside a fence', async () => {
  const h = await fixture()
  const conclusion = '# Conclusion\n\n' + 'Result '.repeat(810) + 'Done.'
  const text = 'Opening\n\n```ts\n' + 'x'.repeat(8_000) + '\n\ninside code\n```\n\n' + conclusion
  h.agent.emit(h.session, { type: 'message', role: 'assistant', text, final: true })
  expect(await h.send({ action: 'read' })).toMatchObject({
    messages: [expect.any(String), expect.any(String), '…\n\n' + conclusion],
    details: [null, expect.any(Object), { markdown: [{ t: 'p' }, { t: 'h', level: 1 }, { t: 'p' }] }],
  })
})

it('keeps the conclusion formatted when the excerpt starts in a long code block', async () => {
  const h = await fixture()
  const text = '~~~ts\n' + 'code line\n'.repeat(800) + '~~~\n\n## Result\n\nDone.'
  h.agent.emit(h.session, { type: 'message', role: 'assistant', text, final: true })
  expect(await h.send({ action: 'read' })).toMatchObject({
    messages: [expect.any(String), expect.any(String), expect.stringMatching(/## Result\n\nDone\.$/)],
    details: [null, expect.any(Object), { markdown: [{ t: 'p' }, { t: 'code' }, { t: 'h', level: 2 }, { t: 'p' }] }],
  })
})

it('does not split a grapheme when there is no nearby Markdown boundary', async () => {
  const h = await fixture()
  const tail = 'x'.repeat(5_992) + 'END'
  const text = 'old'.repeat(50) + '👩🏽‍💻' + tail
  h.agent.emit(h.session, { type: 'message', role: 'assistant', text, final: true })
  expect(await h.send({ action: 'read' })).toMatchObject({
    messages: [expect.any(String), expect.any(String), '…\n\n' + tail],
  })
})

function pipe() {
  const stream = new PassThrough()
  const sent: string[] = []
  const write = (value: object | string) => stream.write((typeof value === 'string' ? value : JSON.stringify(value)) + '\n')
  return {
    lines: createInterface({ input: stream })[Symbol.asyncIterator](),
    start: vi.fn(async (_peer?: string, _identity?: object) => ({ address: 'address', identity: { secret: 'private' } })),
    stop: () => stream.end(),
    send: (value: string) => sent.push(value),
    sent, write,
    request: (request: object) => write({ peer: 'peer', request }),
    async receive() {
      await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0), { interval: 5 })
      return sent.shift()!
    },
  }
}

it.each(['restart', 'close', 'window', 'home'] as const)('persists only a confirmed, attached phone and honors %s', async mode => {
  const h = await fixture()
  const pipes = Array.from({ length: 4 }, pipe)
  const [invite, mac, live, restored] = pipes
  let secret = ''
  const vault = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (value: string) => { secret = value; return Buffer.from('sealed') },
    decryptStringAsync: async (buffer: Buffer) => {
      expect(buffer.toString()).toBe('sealed')
      return { result: secret, shouldReEncrypt: false }
    },
  }
  const problem = vi.fn()
  const changed = vi.fn()
  const connect = () => new MobileHost(h.deps, vault, () => pipes.shift()!, problem, changed)
  const first = connect()
  const home = mode === 'home'
  first.start(home ? 'home' : h.target)
  const { token, orbit: version } = JSON.parse(await mac.receive())
  expect(version).toBe(home ? 3 : 2)
  for (const orbit of [undefined, 1, home ? 2 : 3]) {
    invite.request({ action: 'pair', orbit, text: token })
    expect(JSON.parse(await invite.receive()).status).toBe('denied')
  }
  invite.request({ action: 'pair', orbit: version, text: token })
  const { code } = JSON.parse(await invite.receive())
  expect(await mac.receive()).toBe('code')
  mac.write(code)
  expect(await mac.receive()).toBe('connecting')
  invite.request({ action: 'claim' })
  expect(JSON.parse(await invite.receive()).status).toBe('paired')
  live.request(h.reply)
  expect(JSON.parse(await live.receive()).status).toBe('denied')
  expect(connect().state).toBe('off')
  live.request({ action: 'read' })
  expect(await mac.receive()).toBe('connected')
  if (mode !== 'restart' && !home) {
    if (mode === 'close') mac.write('revoke')
    else mac.stop()
    await vi.waitFor(() => expect(first.state).toBe('off'), { interval: 5 })
    expect(connect().state).toBe('off')
    return
  }
  mac.write('displayed')
  const page = JSON.parse(await live.receive())
  if (home) expect(page.cards).toHaveLength(1)
  else expect(page.session).toBe(h.session)
  const reply = home ? { ...h.reply, session: page.cards[0].session } : h.reply
  live.request(reply)
  expect(JSON.parse(await live.receive()).status).toBe('accepted')
  first.stop()
  const cancelled = connect()
  changed.mockClear()
  cancelled.start()
  expect(cancelled.state).toBe('connecting')
  expect(cancelled.hasGrant).toBe(true)
  cancelled.stop()
  expect(changed).toHaveBeenCalledTimes(2)
  const next = connect()
  expect(next.state).toBe('offline')
  next.start()
  restored.request(reply)
  expect(JSON.parse(await restored.receive()).status).toBe('accepted')
  expect(restored.start).toHaveBeenCalledWith('peer', { secret: 'private' })
  expect(h.agent.callsOf('send')).toHaveLength(1)
  next.revoke()
  expect(connect().state).toBe('off')
  expect(h.deps.db.prepare('SELECT * FROM mobile_receipts').all()).toEqual([])
  expect(problem).not.toHaveBeenCalled()
})
