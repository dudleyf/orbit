import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseCodexThread, unwrappedScript } from '../../../../src/main/outside/thread/codex'
import { COMPRESSED_SUFFIX, readThread, readThreadRecord, THREAD_TAIL_BYTES } from '../../../../src/main/outside/thread/tail'

const FIXTURE = readFileSync(join(__dirname, '../../../fixtures/codex/rollout-thread.jsonl'), 'utf8')

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orbit-codex-thread-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const write = (content: string): string => {
  const path = join(root, 'rollout.jsonl')
  writeFileSync(path, content)
  return path
}

const readCodexThread = (path: string) => readThread(path, parseCodexThread)
const readCodexRecord = (path: string) => readThreadRecord(path, parseCodexThread)

describe('readCodexThread', () => {
  it('only treats the last assistant text in the completed turn as a source of follow-ups', async () => {
    const event = (type: string) => JSON.stringify({ type: 'event_msg', payload: { type } })
    const answer = (phase: string | null) => JSON.stringify({ type: 'response_item',
      payload: { type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text: 'I can review the checklist.' }] } })
    const read = (...lines: string[]) => readCodexRecord(write(lines.join('\n') + '\n'))
    const start = event('task_started')
    const end = event('task_complete')
    for (const phase of ['commentary', 'partial_answer']) {
      const record = await read(start, answer(phase), end)
      expect(record?.thread.items).toHaveLength(1)
      expect(record?.answerComplete).toBe(false)
    }
    expect((await read(start, answer(null), event('turn_aborted'), start, end))?.answerComplete).toBe(false)
    expect((await read(start, answer('commentary'), answer('final_answer'), end))?.answerComplete).toBe(true)
    expect((await read(start, answer(null), end))?.answerComplete).toBe(true)
  })

  it('reads user and assistant messages and groups tool calls between them, oldest first', async () => {
    expect(await readCodexThread(write(FIXTURE))).toEqual({
      items: [
        { kind: 'user', id: 'msg_u1', text: 'Add a health check', at: '2026-11-30T11:00:06.000Z' },
        { kind: 'assistant', id: 'msg_a1', text: 'I will add it.', at: '2026-11-30T11:00:08.000Z' },
        {
          kind: 'tools',
          id: 'fc_1',
          calls: [
            { name: 'shell', summary: 'ls src' },
            { name: 'apply_patch', summary: 'src/health.ts' },
            { name: 'exec_command', summary: 'pnpm test' },
            { name: 'local_shell', summary: 'git status' },
            { name: 'view_image', summary: '/repo/shot.png' },
          ],
        },
        { kind: 'assistant', id: 'msg_a2', text: 'Added the health check.', at: '2026-11-30T11:00:17.000Z' },
        { kind: 'user', id: 'msg_u2', text: 'Now run it\nwith coverage', at: '2026-11-30T11:00:22.000Z' },
        { kind: 'tools', id: 'call_6', calls: [{ name: 'shell', summary: '' }] },
      ],
    })
  })

  it('skips developer messages, injected context, empty and aborted-turn user items, reasoning and outputs', async () => {
    const thread = await readCodexThread(write(FIXTURE))
    const texts = thread!.items.flatMap((i) => (i.kind === 'tools' || i.kind === 'shell' ? [] : [i.text]))
    for (const skipped of ['permissions', 'environment_context', 'AGENTS.md', 'turn_aborted', 'interrupted']) {
      expect(texts.some((t) => t.includes(skipped))).toBe(false)
    }
    expect(texts).not.toContain('')
  })

  it('a request the live voice handed to Codex shows as what Chad said, without the delegation wrapper', async () => {
    const wrapped = '<realtime_delegation>\n  <input>List the files in this folder</input>\n  <transcript_delta>user: List the files in this folder</transcript_delta>\n</realtime_delegation>'
    const line = JSON.stringify({
      timestamp: '2026-12-01T10:00:00.000Z',
      type: 'response_item',
      payload: { type: 'message', id: 'msg_v1', role: 'user', content: [{ type: 'input_text', text: wrapped }] },
    })
    expect((await readCodexThread(write(`${line}\n`)))!.items).toEqual([
      { kind: 'user', id: 'msg_v1', text: 'List the files in this folder', at: '2026-12-01T10:00:00.000Z' },
    ])
  })

  describe('memory provenance footers', () => {
    const footer = '<oai-mem-citation>\n<citation_entries>\nMEMORY.md:1-1|note=[sample]\n</citation_entries>\n<rollout_ids>\n00000001-0000-7000-8000-000000000008\n</rollout_ids>\n</oai-mem-citation>'
    const message = (id: string, text: string, role = 'assistant') => JSON.stringify({
      type: 'response_item', payload: { type: 'message', id, role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] },
    })
    const assistant = (id: string, text: string) => ({ kind: 'assistant', id, text, at: null })

    it.each([
      ['paragraph break', '\n\n', footer],
      ['no separator', '', footer],
      ['CRLF', '\r\n', footer.replaceAll('\n', '\r\n')],
      ['no line breaks', '', footer.replaceAll('\n', '')],
      ['an entries closing tag in the note', '', footer.replace('[sample]', '[documents the </citation_entries> tag]')],
      ['a closing tag in the note', '', footer.replace('[sample]', '[documents the </oai-mem-citation> tag]')],
      ['a quoted entry in the note', '', footer.replace('[sample]', '[see <oai-mem-citation><citation_entries>MEMORY.md:2-2|note=[example]]')],
      ['a tag in the note', '', footer.replace('[sample]', '[documented `<oai-mem-citation>`]')],
    ])('hides a footer with %s and skips a footer-only reply', async (_name, separator, citation) => {
      const markdown = '1. **Reports.**\n   Checked.\n\nDone.'
      const path = write(`${message('answer', `${markdown}${separator}${citation}`)}\n${message('footer', citation)}\n`)
      expect((await readCodexThread(path))!.items).toEqual([assistant('answer', markdown)])
    })

    it('keeps mentions, code examples, nonterminal blocks and user messages', async () => {
      const mention = 'The tag is `<oai-mem-citation>`.'
      const inline = `Example: \`${footer.replaceAll('\n', '')}\``
      const fenced = `Example:\n\n\`\`\`xml\n${footer}\n\`\`\``
      const openFence = `Example:\n\n~~~xml\n${footer}`
      const followedByProse = `${footer}\n\nExample above.`
      const otherMarkup = 'Done.<oai-mem-citation>example</oai-mem-citation>'
      const examples = [mention, inline, fenced, openFence, followedByProse, otherMarkup]
      const lines = examples.map((text, index) => message(`example-${index}`, text))
      lines.push(message('answer', `${fenced}${footer}`), message('user', footer, 'user'))
      expect((await readCodexThread(write(lines.join('\n'))))!.items).toEqual([
        ...examples.map((text, index) => assistant(`example-${index}`, text)),
        assistant('answer', fenced),
        { kind: 'user', id: 'user', text: footer, at: null },
      ])
    })

    it('removes a footer after a closed list fence and preserves the same markup within an open list fence', async () => {
      const fenced = '- ~~~xml\n  <x/>\n  ~~~'
      const example = `- ~~~xml\n${footer.split('\n').map((line) => `  ${line}`).join('\n')}`
      const path = write([message('answer', `${fenced}\n\n${footer}`), message('example', example)].join('\n'))
      expect((await readCodexThread(path))!.items).toEqual([assistant('answer', fenced), assistant('example', example)])
    })

    it('hides a footer attached to a closing fence in a blockquote', async () => {
      const quote = '> ~~~xml\n> <x/>\n> ~~~'
      const path = write(message('answer', quote + footer))
      expect((await readCodexThread(path))!.items).toEqual([assistant('answer', quote)])
    })

    it('keeps an inline example without rollout IDs before an attached footer', async () => {
      const compact = footer.replaceAll('\n', '')
      const example = 'See ' + compact.replace(/<rollout_ids>.*<\/rollout_ids>/, '') + ' for reference.'
      const path = write(message('answer', example + compact))
      expect((await readCodexThread(path))!.items).toEqual([assistant('answer', example)])
    })

    it('handles both opening tags quoted in a note without consuming an earlier example', async () => {
      const example = `Earlier example:\n${footer}\n\nDone.`
      const citation = footer.replace('[sample]', '[documented `<oai-mem-citation><citation_entries>`]').replaceAll('\n', '')
      const ordinary = `${example}${footer.replace('MEMORY.md:1-1|note=[sample]', 'example markup')}`
      const path = write([message('answer', `${example}${citation}`), message('ordinary', ordinary)].join('\n'))
      expect((await readCodexThread(path))!.items).toEqual([assistant('answer', example), assistant('ordinary', ordinary)])
    })

    it('reads a footer-free answer as soon as its streamed rollout record is readable', async () => {
      const line = message('answer', `Done.${footer}`)
      const cut = line.indexOf('<rollout_ids>')
      const path = write(line.slice(0, cut))
      expect((await readCodexRecord(path))!.thread.items).toEqual([])
      appendFileSync(path, line.slice(cut))
      expect((await readCodexRecord(path))!.thread.items).toEqual([assistant('answer', 'Done.')])
    })
  })

  it('shell commands Chad ran from Orbit show as commands with their output, before his message', async () => {
    const text =
      '<bash-input>ls</bash-input><bash-stdout>a.ts\nb.ts</bash-stdout><bash-stderr></bash-stderr>\n' +
      '<bash-input>nope</bash-input><bash-stdout></bash-stdout><bash-stderr>zsh:1: command not found: nope\nExit code 127</bash-stderr>\n\nWhich file is new?'
    const line = JSON.stringify({
      timestamp: '2026-12-01T10:00:00.000Z',
      type: 'response_item',
      payload: { type: 'message', id: 'msg_s1', role: 'user', content: [{ type: 'input_text', text }] },
    })
    expect((await readCodexThread(write(`${line}\n`)))!.items).toEqual([
      { kind: 'shell', id: 'msg_s1:sh0', at: '2026-12-01T10:00:00.000Z', command: 'ls', stdout: 'a.ts\nb.ts', stderr: '' },
      { kind: 'shell', id: 'msg_s1:sh1', at: '2026-12-01T10:00:00.000Z', command: 'nope', stdout: '', stderr: 'zsh:1: command not found: nope\nExit code 127' },
      { kind: 'user', id: 'msg_s1', text: 'Which file is new?', at: '2026-12-01T10:00:00.000Z' },
    ])
  })

  it("Codex's own web searches show as web_search calls of their query, else the page they open", async () => {
    const search = (id: string, action: object) =>
      JSON.stringify({ timestamp: '2026-11-30T11:00:11.000Z', type: 'response_item', payload: { type: 'web_search_call', id, status: 'completed', action } })
    const thread = await readCodexThread(
      write(
        [
          search('ws_1', { type: 'search', query: 'vite 7 release notes' }),
          search('ws_2', { type: 'search', queries: ['vite 7', 'rolldown'] }),
          search('ws_3', { type: 'open_page', url: 'https://vite.dev/blog' }),
          search('ws_4', { type: 'other' }),
        ].join('\n') + '\n',
      ),
    )
    expect(thread!.items).toEqual([
      {
        kind: 'tools',
        id: 'ws_1',
        calls: [
          { name: 'web_search', summary: 'vite 7 release notes' },
          { name: 'web_search', summary: 'vite 7, rolldown' },
          { name: 'web_search', summary: 'https://vite.dev/blog' },
          { name: 'web_search', summary: '' },
        ],
      },
    ])
  })

  it('a code tool call shows its title, else its first line of code', async () => {
    const call = (id: string, args: object) => JSON.stringify({ type: 'response_item', payload: { type: 'function_call', id, name: 'js', arguments: JSON.stringify(args) } })
    const thread = await readCodexThread(write([call('fc_a', { title: 'List the files', code: 'ls()' }), call('fc_b', { code: 'await run()' })].join('\n') + '\n'))
    expect(thread!.items).toEqual([{ kind: 'tools', id: 'fc_a', calls: [{ name: 'js', summary: 'List the files' }, { name: 'js', summary: 'await run()' }] }])
  })

  it("a code tool's script shows as the first tool it calls: a command, a patch's file, an MCP tool", async () => {
    const exec = (id: string, input: string) => JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call', id, name: 'exec', input } })
    const js = (id: string, code: string) => JSON.stringify({ type: 'response_item', payload: { type: 'function_call', id, name: 'js', arguments: JSON.stringify({ code }) } })
    const thread = await readCodexThread(
      write(
        [
          exec('c1', 'const t = 1;\ntext(await tools.exec_command({cmd:"rg -n \\"release\\" scripts", max_output_tokens: 4000}))'),
          exec('c2', "await tools.apply_patch(`*** Begin Patch\n*** Update File: scripts/release.sh\n@@\n-a\n+b\n*** End Patch`)"),
          js('c3', 'text(await tools.mcp__codex_apps__google_drive_search({query: "pricing"}))'),
        ].join('\n') + '\n',
      ),
    )
    expect(thread!.items).toEqual([
      {
        kind: 'tools',
        id: 'c1',
        calls: [
          { name: 'exec_command', summary: 'rg -n "release" scripts' },
          { name: 'apply_patch', summary: 'scripts/release.sh' },
          { name: 'mcp__codex_apps__google_drive_search', summary: 'pricing' },
        ],
      },
    ])
  })

  it("a long script literal is cut before it is read, its escapes shown as text", async () => {
    const body = 'x'.repeat(900)
    const input = `await tools.exec_command({ cmd: "cat <<'EOF' > a.md\\n# Title\\n${body}" })`
    const line = JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call', id: 'c1', name: 'exec', input } })
    const thread = await readCodexThread(write(line + '\n'))
    const call = (thread!.items[0] as { calls: { name: string; summary: string }[] }).calls[0]!
    expect(call.name).toBe('exec_command')
    expect(call.summary.startsWith("cat <<'EOF' > a.md # Title xxx")).toBe(true)
    expect(call.summary).not.toContain('\\')
  })

  it('shows images attached to a user message', async () => {
    const png = Buffer.from('fake-png').toString('base64')
    const msg = (id: string, content: unknown[]) => JSON.stringify({ type: 'response_item', payload: { type: 'message', id, role: 'user', content } })
    const thread = await readCodexThread(
      write(
        [
          msg('m1', [{ type: 'input_text', text: 'This screen' }, { type: 'input_image', image_url: `data:image/png;base64,${png}` }]),
          msg('m2', [{ type: 'input_image', image_url: 'https://example.com/remote.png' }]),
          msg('m3', [{ type: 'input_text', text: '<orbit_context>\nContext from Orbit\n</orbit_context>\n\nPick up the pricing table' }]),
        ].join('\n') + '\n',
      ),
    )
    expect(thread!.items).toEqual([
      { kind: 'user', id: 'm1', text: 'This screen', at: null, images: [`data:image/png;base64,${png}`] },
      { kind: 'user', id: 'm3', text: 'Pick up the pricing table', at: null },
    ])
  })

  it('reads a message with an image and a PDF as Codex records it: the image wrappers are no text, the PDF a file', async () => {
    // As Codex 0.171 records `exec <text> -i dot.png` (captured 2026-12-02): the wrapper parts and the image come before
    // the one text part Orbit sends, which starts with its PDF lines.
    const png = Buffer.from('fake-png').toString('base64')
    const pdf = 'Attached PDF "t.pdf": /tmp/pdfprobe/attachments/0b0c9a1e-4d6b-4b8a-9f00-000000000000.pdf'
    const content = [
      { type: 'input_text', text: '<image name=[Image #1] path="/tmp/pdfprobe/dot.png">' },
      { type: 'input_image', image_url: `data:image/png;base64,${png}`, detail: 'original' },
      { type: 'input_text', text: '</image>' },
      { type: 'input_text', text: `${pdf}\n\nReply with only the word ok.` },
    ]
    const imageOnly = content.slice(0, 3)
    const msg = (id: string, c: unknown[]) => JSON.stringify({ type: 'response_item', payload: { type: 'message', id, role: 'user', content: c } })
    const thread = await readCodexThread(write([msg('m1', content), msg('m2', imageOnly)].join('\n') + '\n'))
    expect(thread!.items).toEqual([
      { kind: 'user', id: 'm1', text: 'Reply with only the word ok.', at: null, images: [`data:image/png;base64,${png}`], files: ['t.pdf'] },
      { kind: 'user', id: 'm2', text: '', at: null, images: [`data:image/png;base64,${png}`] },
    ])
  })

  it('keeps what Chad typed that only looks like a wrapper or an injected message', async () => {
    const msg = (id: string, c: unknown[]) => JSON.stringify({ type: 'response_item', payload: { type: 'message', id, role: 'user', content: c } })
    const pdf = 'Attached PDF "spec.pdf": /o/attachments/0b0c9a1e-4d6b-4b8a-9f00-000000000000.pdf'
    const thread = await readCodexThread(
      write(
        [
          // Markup with no image beside it is his text.
          msg('m1', [{ type: 'input_text', text: '<image href="example.svg" />' }]),
          // A heading of his after Orbit's PDF lines is no injected message.
          msg('m2', [{ type: 'input_text', text: `${pdf}\n\n# AGENTS.md instructions\nUpdate them` }]),
          // Codex's own injected message is still left out.
          msg('m3', [{ type: 'input_text', text: '# AGENTS.md instructions for /x\n...' }]),
        ].join('\n') + '\n',
      ),
    )
    expect(thread!.items).toEqual([
      { kind: 'user', id: 'm1', text: '<image href="example.svg" />', at: null },
      { kind: 'user', id: 'm2', text: '# AGENTS.md instructions\nUpdate them', at: null, files: ['spec.pdf'] },
    ])
  })

  it('shows PDFs Orbit attached (lines naming their saved paths, ahead of the text) as files, not text', async () => {
    const msg = (id: string, content: unknown[]) => JSON.stringify({ type: 'response_item', payload: { type: 'message', id, role: 'user', content } })
    const lines = 'Attached PDF "Q3 report.pdf": /o/attachments/0c0c9a1e-4d6b-4b8a-9f00-000000000000.pdf\nAttached PDF "notes.pdf": /o/attachments/0d0c9a1e-4d6b-4b8a-9f00-000000000000.pdf'
    const thread = await readCodexThread(
      write(
        [
          msg('m1', [{ type: 'input_text', text: lines }, { type: 'input_text', text: 'Compare these' }]),
          msg('m2', [{ type: 'input_text', text: lines.split('\n')[1]! }]),
          // A handoff after the PDF lines is still read as Orbit context, not as Chad's words.
          msg('m3', [{ type: 'input_text', text: `${lines.split('\n')[0]!}\n<orbit_context>\nContext from Orbit\n</orbit_context>\n\nPick up the table` }]),
        ].join('\n') + '\n',
      ),
    )
    expect(thread!.items).toEqual([
      { kind: 'user', id: 'm1', text: 'Compare these', at: null, files: ['Q3 report.pdf', 'notes.pdf'] },
      { kind: 'user', id: 'm2', text: '', at: null, files: ['notes.pdf'] },
      { kind: 'user', id: 'm3', text: 'Pick up the table', at: null, files: ['Q3 report.pdf'] },
    ])
  })

  it('an item without an id takes its byte offset as its id', async () => {
    const head = JSON.stringify({ type: 'session_meta', payload: {} }) + '\n'
    const user = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] } })
    expect((await readCodexThread(write(head + user + '\n')))!.items).toEqual([{ kind: 'user', id: `@${Buffer.byteLength(head)}`, text: 'Hi', at: null }])
  })

  it('reads the whole of a large rollout: a message folded before the live window still shows first', async () => {
    const filler = JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', pad: 'x'.repeat(4096) } })
    const lines = Array.from({ length: Math.ceil((THREAD_TAIL_BYTES * 2.5) / filler.length) }, () => filler)
    const early = JSON.stringify({ type: 'response_item', payload: { type: 'message', id: 'msg_early', role: 'user', content: [{ type: 'input_text', text: 'The first ask' }] } })
    const thread = await readCodexThread(write([early, ...lines].join('\n') + '\n' + FIXTURE))
    expect(thread!.items[0]).toMatchObject({ kind: 'user', id: 'msg_early', text: 'The first ask' })
    expect(thread!.items[1]).toMatchObject({ kind: 'user', id: 'msg_u1' })
  })

  it('a missing rollout reads as null', async () => {
    expect(await readCodexThread(join(root, 'missing.jsonl'))).toBeNull()
  })

  it('a rollout Codex compressed reads as the same rollout plain, small or past the live window', async () => {
    const filler = JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', pad: 'x'.repeat(4096) } })
    const lines = Array.from({ length: Math.ceil((THREAD_TAIL_BYTES * 2.5) / filler.length) }, () => filler)
    const early = JSON.stringify({ type: 'response_item', payload: { type: 'message', id: 'msg_early', role: 'user', content: [{ type: 'input_text', text: 'The first ask' }] } })
    for (const content of [FIXTURE, [early, ...lines].join('\n') + '\n' + FIXTURE]) {
      const plain = write(content)
      const compressed = `${plain}${COMPRESSED_SUFFIX}`
      writeFileSync(compressed, zstdCompressSync(Buffer.from(content)))
      const record = await readCodexRecord(compressed)
      expect(record!.thread.items.length).toBeGreaterThan(0)
      expect(record).toEqual(await readCodexRecord(plain))
    }
  })
})

/** A Codex `update_plan` call as a rollout records it: a function_call whose arguments are JSON text. */
const planCall = (id: string, plan: { step: string; status: string }[]): string =>
  JSON.stringify({
    timestamp: '2026-11-30T11:00:30.000Z',
    type: 'response_item',
    payload: { type: 'function_call', id, call_id: `call_${id}`, name: 'update_plan', arguments: JSON.stringify({ explanation: 'Next up', plan }) },
  })

describe('unwrappedScript', () => {
  it('reads a shell-wrapped command line as the script it runs', () => {
    expect(unwrappedScript("/bin/zsh -lc 'echo ORBIT-APPROVAL-OK > approved.txt'")).toBe('echo ORBIT-APPROVAL-OK > approved.txt')
    expect(unwrappedScript("bash -c 'pnpm test'")).toBe('pnpm test')
    expect(unwrappedScript("/bin/sh -lc 'cat a.ts\nrg foo'")).toBe('cat a.ts\nrg foo')
  })

  it("unquotes a quote the script holds ('\\'')", () => {
    expect(unwrappedScript(`/bin/zsh -lc 'echo '\\''hi'\\'' > a.txt'`)).toBe(`echo 'hi' > a.txt`)
  })

  it('leaves any other command as is', () => {
    expect(unwrappedScript('pnpm test')).toBe('pnpm test')
    expect(unwrappedScript('/bin/zsh -lc "echo hi"')).toBe('/bin/zsh -lc "echo hi"')
    expect(unwrappedScript("fish -c 'echo hi'")).toBe("fish -c 'echo hi'")
    expect(unwrappedScript("/bin/zsh -lc 'echo 'hi''")).toBe("/bin/zsh -lc 'echo 'hi''")
  })
})

describe('the task list of a Codex session', () => {
  it('is absent when the rollout has no plan', async () => {
    expect((await readCodexRecord(write(FIXTURE)))!.tasks).toBeNull()
  })

  it('is the latest update_plan call, each one the whole plan', async () => {
    const record = [
      FIXTURE.trimEnd(),
      planCall('fc_p1', [
        { step: 'Read the handler', status: 'in_progress' },
        { step: 'Add the route', status: 'pending' },
      ]),
      planCall('fc_p2', [
        { step: 'Read the handler', status: 'completed' },
        { step: 'Add the route', status: 'in_progress' },
        { step: 'Run the tests', status: 'pending' },
      ]),
    ].join('\n')
    const read = await readCodexRecord(write(record))
    expect(read!.tasks).toEqual([
      { text: 'Read the handler', status: 'completed' },
      { text: 'Add the route', status: 'in_progress' },
      { text: 'Run the tests', status: 'pending' },
    ])
    // The calls still show among the thread's tool calls.
    const last = read!.thread.items.at(-1)
    expect(last?.kind === 'tools' && last.calls.slice(-2).map((c) => c.name)).toEqual(['update_plan', 'update_plan'])
  })

  it('a plan folded before the live window is still the list', async () => {
    const filler = JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', pad: 'x'.repeat(4096) } })
    const fill = Array.from({ length: Math.ceil((THREAD_TAIL_BYTES * 2.5) / filler.length) }, () => filler)
    const record = [planCall('fc_p1', [{ step: 'Early step', status: 'in_progress' }]), ...fill, FIXTURE.trimEnd()].join('\n')
    const read = await readCodexRecord(write(record))
    expect(read!.tasks).toEqual([{ text: 'Early step', status: 'in_progress' }])
  })

  it('plan arguments that are not JSON leave the list as it was', async () => {
    const torn = JSON.stringify({ type: 'response_item', payload: { type: 'function_call', id: 'fc_t', name: 'update_plan', arguments: '{"plan": [' } })
    const record = [planCall('fc_p1', [{ step: 'Only step', status: 'pending' }]), torn].join('\n')
    expect((await readCodexRecord(write(record)))!.tasks).toEqual([{ text: 'Only step', status: 'pending' }])
  })
})
