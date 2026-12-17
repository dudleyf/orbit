// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import { mobileHome } from '../../../src/main/mobile/home'
import { makeGroup, setPinned } from '../../../src/main/store/board'
import { getRun, listBoardRuns, setNativeRef } from '../../../src/main/store/runs'
import { choiceForModel, listedModels } from '../../../src/shared/models'
import { groupCardKey, sessionRefKey } from '../../../src/shared/board'
import type { CliProvider } from '../../../src/shared/types'
import { pilot } from './host'

type Board = {
  status: string
  models: { id: string; effort: string }[]
  projects: { id: string; label: string }[]
  cards: { session: string; title: string; group?: string; pinned: boolean }[]
  revision: string
}

async function setup(provider: CliProvider = 'claude') {
  const h = await pilot()
  onTestFinished(h.dispose)
  let active = true
  const hidden = new Set<string>()
  const model = listedModels(provider, {}).find(m => !m.route)!
  const deps = { ...h.deps, claude: { currentRequest: () => undefined }, providerShown: (p: string) => !hidden.has(p),
    startingChoice: () => choiceForModel(model.id, false, undefined, provider) }
  const connect = () => mobileHome(deps, 'phone', () => active)
  const handle = connect()
  const send = (value: object) => handle('phone', value)
  const board = async () => await send({ action: 'read' }) as Board
  const page = await board()
  const start = { action: 'start', project: page.projects[0]!.id, text: 'Start a test', revision: page.revision,
    model: page.models[0]!.id, effort: page.models[0]!.effort, id: 'first' }
  return { ...h, deps, start, hidden, connect, handle, send, board, page, revoke: () => { active = false } }
}

it.each(['claude', 'codex', 'gemini'] as const)('starts and continues one %s card across reconnects', async provider => {
  const h = await setup(provider)
  const bytes = Buffer.alloc(24_000, 42)
  const file = { mediaType: 'text/plain', name: 'input.txt', data: bytes.toString('base64') }
  const initial = { ...h.start, text: '', images: [file] }
  const created = await h.send(initial)
  expect(created).toMatchObject({ status: 'accepted', session: expect.any(String) })
  const again = h.connect()
  expect(await again('phone', initial)).toEqual(created)
  expect(await again('phone', { action: 'receipt', id: 'first' })).toEqual(created)
  expect(await h.send({ ...initial, images: [{ ...file, data: 'Zm9v' }] })).toEqual({ status: 'conflict' })
  if (!('session' in created) || typeof created.session !== 'string') throw new Error('Missing card')
  const { session } = created
  const agent = provider === 'claude' ? h.agent : h[provider]
  const first = agent.callsOf('start').at(-1)!
  const id = first.cfg.runId
  expect(first.firstMessage).toBe('')
  const stored = first.images![0]!
  expect(stored).toMatchObject({ mediaType: 'text/plain', name: 'input.txt' })
  expect(await readFile(stored.path)).toEqual(bytes)
  expect(listBoardRuns(h.deps.db)).toHaveLength(2)
  expect(getRun(h.deps.db, id)).toMatchObject({ provider, folder: h.root, permissionProfile: 'auto' })
  expect((await h.board()).cards.map(c => c.session)).toContain(session)
  const read = { action: 'read', session }
  const page = await h.send(read)
  expect(page).toMatchObject({ status: 'ok', session, attachments: true, messages: [''],
    details: [{ files: ['input.txt'], images: 0 }] })
  expect(JSON.stringify(page)).not.toContain(stored.path)
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/q0cAAAAASUVORK5CYII='
  const reply = { action: 'reply', text: 'one more', session, id: 'second', images: [{ mediaType: 'image/png', data: png }] }
  expect(await h.send(reply)).toEqual({ status: 'busy' })
  agent.emit(id, { type: 'turn.completed' })
  expect(await h.send(reply)).toEqual({ status: 'accepted' })
  expect(await again('phone', reply)).toEqual({ status: 'accepted' })
  expect(agent.callsOf('send')).toHaveLength(1)
  const sent = agent.callsOf('send')[0]!
  expect(sent).toMatchObject({ runId: id, text: 'one more', images: [{ mediaType: 'image/png' }] })
  expect(await readFile(sent.images![0]!.path, 'base64')).toBe(png)
  expect(await h.send({ action: 'receipt', session: h.page.cards[0]!.session, id: 'second' })).toEqual({ status: 'missing' })
  agent.emit(id, { type: 'request.opened', providerRequestId: 'q', kind: 'approval', prompt: {} })
  expect(await h.send(read)).toMatchObject({ blocked: 'Review this request on your Mac.' })
  expect(await h.send({ action: 'allow', session, generation: 'q', id: 'three' })).toEqual({ status: 'stale' })
  setNativeRef(h.deps.db, id, 'other')
  expect(await h.send(read)).toEqual({ status: 'unavailable' })
})

it('rejects foreign devices, stale choices, arbitrary paths and hidden sessions', async () => {
  const h = await setup()
  const session = h.page.cards[0]!.session
  expect(await h.handle('other', { action: 'read' })).toEqual({ status: 'denied' })
  expect(await h.handle('other', h.start)).toEqual({ status: 'denied' })
  for (const change of [{ project: '/' }, { revision: 'old' }, { effort: 'other' }, { model: 'other' }]) {
    expect(await h.send({ ...h.start, ...change })).toEqual({ status: 'stale' })
  }
  expect(await h.send({ ...h.start, text: ' !whoami' })).toEqual({ status: 'invalid' })
  h.hidden.add('claude')
  expect((await h.board()).cards).toEqual([])
  expect(await h.send({ action: 'read', session })).toEqual({ status: 'unavailable' })
  h.revoke()
  expect(await h.send({ action: 'read' })).toEqual({ status: 'denied' })
  expect(listBoardRuns(h.deps.db)).toHaveLength(1)
})

it('honors revocation while checking a model, before creating the run', async () => {
  const h = await setup()
  h.agent.checkModel = async () => h.revoke()
  expect(await h.send(h.start)).toEqual({ status: 'denied' })
  expect(listBoardRuns(h.deps.db)).toHaveLength(1)
})

it('reflects desktop group pins and opens a new Scratch thread without exposing it as a project', async () => {
  const h = await setup('codex')
  await h.send({ ...h.start, project: h.page.projects.find(p => p.label === 'Scratch')!.id })
  h.agent.emit(h.runId, { type: 'request.opened', providerRequestId: 'test', kind: 'approval', prompt: {} })
  const keys = listBoardRuns(h.deps.db).map(({ run }) => sessionRefKey(run.provider, run.nativeRef!))
  const group = makeGroup(h.deps.db, keys, 'One project')
  setPinned(h.deps.db, groupCardKey(group.id), true)
  const { cards, projects } = await h.board()
  expect(cards).toHaveLength(2)
  expect(cards.every(c => c.group === 'One project' && c.pinned)).toBe(true)
  expect(cards).toMatchObject([{ section: 'Needs you', detail: 'Approval' }, { section: 'Working', detail: '' }])
  expect(projects).toHaveLength(2)
})

it('removes a terminal-held card and its folder, even if a start was already being checked', async () => {
  const h = await setup()
  const held = vi.spyOn(h.deps.supervisor, 'terminalHolds').mockReturnValue(false)
  h.agent.checkModel = async () => { held.mockReturnValue(true) }
  expect(await h.send(h.start)).toEqual({ status: 'failed' })
  expect(await h.board()).toMatchObject({ cards: [], projects: [{ label: 'Scratch' }] })
  expect(await h.send({ action: 'read', session: h.page.cards[0]!.session })).toEqual({ status: 'unavailable' })
  expect(listBoardRuns(h.deps.db)).toHaveLength(1)
})

it('rejects a start when the requested provider disappears during the check', async () => {
  const h = await setup('gemini')
  h.gemini.checkModel = async () => { h.hidden.add('gemini') }
  expect(await h.send(h.start)).toEqual({ status: 'failed' })
  expect(h.gemini.callsOf('start')).toHaveLength(0)
})

it('keeps Full sessions off Home and preserves card identities across pages', async () => {
  const h = await setup()
  const start = (permissionProfile: 'auto' | 'full') => h.deps.supervisor.startRun('codex',
    { text: 'Another thread', images: [] }, { folder: h.root, permissionProfile })
  await start('full')
  expect((await h.board()).cards).toHaveLength(1)
  for (let i = 0; i < 30; i++) await start('auto')
  const first = await h.board()
  expect(first).toMatchObject({ more: true })
  expect(first.cards).toHaveLength(30)
  const last = await h.send({ action: 'read', offset: 30 }) as Board
  expect(last).toMatchObject({ more: false })
  expect(last.cards).toHaveLength(1)
  expect(new Set([...first.cards, ...last.cards].map(c => c.session)).size).toBe(31)
})
