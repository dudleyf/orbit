// @vitest-environment node
import { mkdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { mobileHome } from '../../../src/main/mobile/home'
import { makeGroup, setPinned } from '../../../src/main/store/board'
import { getRun, listBoardRuns, setNativeRef } from '../../../src/main/store/runs'
import { renameInOrbit } from '../../../src/main/store/sessionTitles'
import { choiceForModel, listedModels } from '../../../src/shared/models'
import { childPinKey, groupCardKey, sessionRefKey } from '../../../src/shared/board'
import type { CliProvider } from '../../../src/shared/types'
import { pilot } from './host'

type Board = {
  status: string
  models: { id: string; effort: string }[]
  projects: { id: string; label: string }[]
  cards: {
    session: string
    title: string
    pinned: boolean
    group?: string
    parent?: string
    parentTitle?: string
    sideSession?: boolean
    differentFolder?: boolean
  }[]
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

it('links pinned side sessions to their eligible family root across providers and named groups', async () => {
  const h = await setup()
  const parent = getRun(h.deps.db, h.runId)!
  const parentKey = sessionRefKey(parent.provider, parent.nativeRef!)
  const start = (text: string, parentRef?: string) => h.deps.supervisor.startRun('codex',
    { text, images: [] }, { folder: h.root, parentRef })
  const sameTitle = await start(h.page.cards[0]!.title)
  const child = await start('Review authentication', parentKey)
  const grandchild = await start('Review errors', sessionRefKey(child.provider, child.nativeRef!))
  const childKey = sessionRefKey(child.provider, child.nativeRef!)
  setPinned(h.deps.db, childPinKey(childKey), true)
  makeGroup(h.deps.db, [parentKey, sessionRefKey(sameTitle.provider, sameTitle.nativeRef!)], 'Release reviews')

  h.codex.emit(child.id, { type: 'request.opened', providerRequestId: 'q', kind: 'approval', prompt: {} })
  const { cards } = await h.board()
  const parentSession = h.page.cards[0]!.session
  const review = cards.find(c => c.title === 'Review authentication')!
  expect(cards).toHaveLength(4)
  expect(cards.filter(c => c.parent === undefined)).toHaveLength(2)
  expect(cards.filter(c => c.parent === parentSession)).toMatchObject([
    { title: 'Review authentication', pinned: true, section: 'Needs you', detail: 'Approval' },
    { title: 'Review errors', pinned: false, section: 'Working' },
  ])
  expect(cards.every(c => c.group === 'Release reviews')).toBe(true)
  expect(cards.filter(c => c.sideSession).map(c => c.parentTitle)).toEqual([h.page.cards[0]!.title, h.page.cards[0]!.title])
  expect(await h.send({ action: 'read', session: review.session })).toMatchObject({
    status: 'ok', session: review.session, messages: ['Review authentication'],
  })

  h.hidden.add('claude')
  const filtered = await h.board()
  expect(filtered.cards.map(c => c.session.split(':')[0])).toEqual([child.id, grandchild.id, sameTitle.id])
  expect(filtered.cards[0]).toMatchObject({ session: review.session, section: 'Needs you', pinned: true, sideSession: true })
  expect(filtered.cards[0]!.parent).toBeUndefined()
  expect(filtered.cards[0]!.parentTitle).toBeUndefined()
  expect(filtered.cards[0]!.group).toBeUndefined()
  expect(filtered.cards[1]?.parent).toBe(review.session)
  expect(JSON.stringify(filtered.cards)).not.toContain(parentSession)
  expect(filtered.cards[0]!.differentFolder).toBeUndefined()
  expect(await h.send({ action: 'read', session: parentSession })).toEqual({ status: 'unavailable' })
  expect(await h.send({ action: 'read', session: review.session })).toMatchObject({ status: 'ok' })
})

it('does not send unavailable parent metadata for a side session of a Full session', async () => {
  const h = await setup('codex')
  const privateFolder = join(h.root, 'Private project')
  await mkdir(privateFolder)
  const parent = await h.deps.supervisor.startRun('codex',
    { text: 'Private parent', images: [] }, { folder: privateFolder, permissionProfile: 'full' })
  await h.deps.supervisor.startRun('codex', { text: 'Shareable child', images: [] },
    { folder: h.root, parentRef: sessionRefKey(parent.provider, parent.nativeRef!) })
  const board = await h.board()
  expect(JSON.stringify(board)).not.toMatch(/Private parent|Private project/)
  const { cards } = board
  expect(cards.every(c => c.parent === undefined && c.parentTitle === undefined && c.group === undefined)).toBe(true)
  const child = cards.find(c => c.title === 'Shareable child')!
  expect(child.sideSession).toBe(true)
  expect(child.differentFolder).toBeUndefined()
  expect(await h.send({ action: 'read', session: child.session })).toMatchObject({ status: 'ok' })
})

it('bounds parent titles for compatibility and distinguishes folders with equal labels', async () => {
  const h = await setup()
  const parent = getRun(h.deps.db, h.runId)!
  const title = 'Release overview ' + 'x'.repeat(76) + ' Searchable suffix'
  renameInOrbit(h.deps.db, parent.provider, parent.nativeRef!, title)
  const folder = join(h.root, basename(h.root))
  await mkdir(folder)
  await h.deps.supervisor.startRun('codex', { text: 'Independent review', images: [] },
    { folder, parentRef: sessionRefKey(parent.provider, parent.nativeRef!) })
  const readChild = async () => (await h.board()).cards.find(c => c.title === 'Independent review')
  expect(await readChild()).toMatchObject({
    parent: h.page.cards[0]!.session, parentTitle: title, group: title.slice(0, 80), sideSession: true,
    folder: basename(h.root), differentFolder: true,
  })

  const unicodeTitle = 'x'.repeat(79) + '🔍' + 'y'.repeat(58) + '🚀'
  renameInOrbit(h.deps.db, parent.provider, parent.nativeRef!, unicodeTitle)
  expect(await readChild()).toMatchObject({ parentTitle: unicodeTitle.slice(0, 139), group: unicodeTitle.slice(0, 79) })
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
  const start = (permissionProfile: 'auto' | 'full', parentRef?: string) => h.deps.supervisor.startRun('codex',
    { text: 'Another thread', images: [] }, { folder: h.root, permissionProfile, parentRef })
  await start('full')
  expect((await h.board()).cards).toHaveLength(1)
  const parent = getRun(h.deps.db, h.runId)!
  const child = await start('auto', sessionRefKey(parent.provider, parent.nativeRef!))
  for (let i = 1; i < 30; i++) await start('auto')
  const first = await h.board()
  expect(first).toMatchObject({ more: true })
  expect(first.cards).toHaveLength(30)
  const last = await h.send({ action: 'read', offset: 30 }) as Board
  expect(last).toMatchObject({ more: false })
  expect(last.cards).toHaveLength(1)
  expect(new Set([...first.cards, ...last.cards].map(c => c.session)).size).toBe(31)
  expect(last.cards[0]!.session).toBe(h.page.cards[0]!.session)
  const side = first.cards.find(c => c.parent === last.cards[0]!.session)!
  expect(side.session.split(':')[0]).toBe(child.id)
  expect(side).toMatchObject({ parentTitle: last.cards[0]!.title, sideSession: true })
  expect(await h.send({ action: 'read', session: side.session })).toMatchObject({ status: 'ok' })
})
