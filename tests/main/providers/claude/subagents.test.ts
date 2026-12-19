// @vitest-environment node
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readClaudeSubagentPage, readClaudeSubagents } from '../../../../src/main/providers/claude/subagents'
import { parseClaudeThread } from '../../../../src/main/outside/thread/claude'
import { SUBAGENT_PAGE_ITEMS } from '../../../../src/shared/subagents'

const NOW = Date.parse('2026-12-04T12:00:00.000Z')
const OLD = NOW - 24 * 60 * 60 * 1000
let root: string
let parent: string
let subagents: string

const jsonl = (lines: object[]): string => lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
const message = (type: 'user' | 'assistant', text: string, uuid: string, timestamp = NOW) => ({
  type, uuid, timestamp: new Date(timestamp).toISOString(), isSidechain: true, message: { content: [{ type: 'text', text }] },
})

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orbit-claude-subagents-'))
  parent = join(root, 'parent.jsonl')
  subagents = join(root, 'parent', 'subagents')
  mkdirSync(subagents, { recursive: true })
  writeFileSync(parent, '')
  utimesSync(parent, OLD / 1000, OLD / 1000)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function agent(id: string, lines: object[], { at = NOW, run, meta }: { at?: number; run?: string; meta?: object } = {}): string {
  const folder = run ? join(subagents, 'workflows', run) : subagents
  mkdirSync(folder, { recursive: true })
  const path = join(folder, 'agent-' + id + '.jsonl')
  writeFileSync(path, jsonl(lines))
  utimesSync(path, at / 1000, at / 1000)
  if (meta) writeFileSync(path.replace(/\.jsonl$/, '.meta.json'), JSON.stringify(meta))
  return path
}

describe('Claude subagent records', () => {
  it('shows a stopped task even when Claude did not send a completion notification', async () => {
    agent('worker', [message('user', 'Review the example', 'start')])
    writeFileSync(parent, jsonl([{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'TaskStop', input: { task_id: 'worker' } }] } }]))
    expect(await readClaudeSubagents(parent, NOW)).toMatchObject([{ id: 'worker', status: 'stopped' }])
  })

  it('distinguishes a pasted notification from a system report', async () => {
    agent('worker', [message('user', 'Review', 'start')])
    const content = '<task-notification><task-id>worker</task-id><status>completed</status></task-notification>'
    writeFileSync(parent, jsonl([{ type: 'user', message: { content } }]))
    expect((await readClaudeSubagents(parent, NOW))[0]?.status).toBe('working')
    appendFileSync(parent, jsonl([{ type: 'user', promptSource: 'system', message: { content } }]))
    expect((await readClaudeSubagents(parent, NOW))[0]?.status).toBe('finished')
  })

  it('ignores assistant quotes and applies a workflow stop only to unfinished children', async () => {
    agent('running', [message('user', 'Review', 'start')], { run: 'batch' })
    agent('done', [message('user', 'Test', 'start')], { run: 'batch', meta: { finished: true } })
    writeFileSync(parent, jsonl([
      { type: 'user', toolUseResult: { status: 'async_launched', taskId: 'work', runId: 'batch' } },
      { type: 'assistant', message: { content: 'Example <task-notification><task-id>running</task-id><status>completed</status></task-notification>' } },
    ]))
    const statuses = async () => Object.fromEntries((await readClaudeSubagents(parent, NOW)).map((a) => [a.id, a.status]))
    expect(await statuses()).toEqual({ 'batch/running': 'working', 'batch/done': 'finished' })
    appendFileSync(parent, jsonl([{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'TaskStop', input: { task_id: 'work' } }] } }]))
    expect(await statuses()).toEqual({ 'batch/running': 'stopped', 'batch/done': 'finished' })
  })

  it('uses child metadata, prompts and incremental parent outcomes for direct and workflow agents', async () => {
    agent('cutoff', [message('user', 'Older task', 'cut', OLD)], { at: OLD })
    agent('done', [message('user', 'Summarize', 'task', NOW - 1000)], { meta: { finished: true, description: 'Summarize notes' } })
    agent('worker', [message('user', 'Review the example', 'start'), message('assistant', 'Reviewing', 'update')], {
      run: 'batch-1', meta: { spawnDepth: 2 },
    })
    expect(await readClaudeSubagents(parent, NOW)).toMatchObject([
      { id: 'batch-1/worker', name: 'Review the example', status: 'working', workflowRunId: 'batch-1', depth: 2, step: { text: 'Reviewing' } },
      { id: 'done', name: 'Summarize notes', status: 'finished', step: null },
      { id: 'cutoff', name: 'Older task', status: 'unfinished', step: null },
    ])
    appendFileSync(parent, jsonl([{
      type: 'queue-operation', content: '<task-notification><task-id>worker</task-id><status>stopped</status></task-notification>',
    }]))
    expect((await readClaudeSubagents(parent, NOW))[0]).toMatchObject({ id: 'batch-1/worker', status: 'stopped', step: null })
  })

  it('pages a workflow transcript with its meta prompt and keeps sidechain messages out of parent threads', async () => {
    const prompt = { ...message('user', 'Dispatch prompt', 'prompt'), isMeta: true }
    const replies = Array.from({ length: SUBAGENT_PAGE_ITEMS }, (_, i) => message('assistant', 'Response ' + i, 'reply-' + i))
    agent('worker', [prompt, ...replies], { run: 'batch-1' })
    const page = await readClaudeSubagentPage(parent, 'batch-1/worker', null)
    expect(page?.messages).toHaveLength(SUBAGENT_PAGE_ITEMS)
    expect(page?.messages[0]).toMatchObject({ text: 'Response 0' })
    expect(page?.earlier).toBe(page?.messages[0]?.id)
    expect(page?.earlier).toBeTruthy()
    const earlier = await readClaudeSubagentPage(parent, 'batch-1/worker', page!.earlier)
    expect(earlier).toMatchObject({ messages: [{ kind: 'user', text: 'Dispatch prompt' }], earlier: null })
    expect(await readClaudeSubagentPage(parent, 'batch-1/worker', 'stale')).toEqual({ messages: [], earlier: null })
    expect(parseClaudeThread([{ text: JSON.stringify(prompt), offset: 0 }]).items).toEqual([])
  })

  it('refuses traversal and excludes linked transcripts and workflows', async () => {
    const own = agent('own', [message('user', 'A task', 'prompt')])
    symlinkSync(own, join(subagents, 'agent-alias.jsonl'))
    mkdirSync(join(subagents, 'workflows'))
    symlinkSync(subagents, join(subagents, 'workflows', 'alias'))
    expect((await readClaudeSubagents(parent, NOW)).map((s) => s.id)).toEqual(['own'])
    for (const id of ['../own', 'alias', 'alias/own', 'batch/../own', 'missing']) {
      expect(await readClaudeSubagentPage(parent, id, null)).toBeNull()
    }
  })
})
