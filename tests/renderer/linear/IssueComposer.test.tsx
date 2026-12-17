import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { App } from '../../../src/renderer/App'
import { createFixtureBridge, DOT_PREVIEWS, sampleSeed } from '../../../src/renderer/fixtures/orbit.fixture'
import type { Outcome, Preview, Read } from '../../../src/shared/linear'
import { deferred } from '../../deferred'
import { attachedFiles } from '../attached'
import { pasteFiles } from '../helpers'

// Terminal support probes canvas on import. No terminal is opened in these jsdom tests.
vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))

const prompt = 'Review the export path'
const second = { id: '10000000-0000-4000-8000-000000000005', key: 'P-2', name: 'Release' }
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = async (name: string | RegExp) => act(async () => { fireEvent.click(button(name)) })
const pick = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })) })
const pickPermission = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name })) })
const box = () => screen.getByRole('combobox', { name: 'Message' })
const type = (text = prompt) => fireEvent.change(box(), { target: { value: text } })
const project = () => screen.getByRole('button', { name: 'Projects' })
const choose = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name: 'Projects' }))
  await act(async () => { fireEvent.click(screen.getByRole('option', { name })) })
}
const open = (n = 12) => click('Start session for ENG-' + n)

async function setup() {
  const linear = sampleSeed().linear!
  linear.catalog.projects.push(second)
  const { scope, projects } = linear.catalog
  const target = { ...scope, projectId: projects[0]!.id, issueId: linear.issues.find(i => i.key === 'ENG-12')!.id }
  const bridge = createFixtureBridge({ linear, dot: DOT_PREVIEWS.ready, settings: {
    'agent.preferred': 'claude', 'ui.selected': 'linear', 'composer.openStarted': 'open',
    'composer.folder': '/home', 'linear.folder': '/section',
  } })
  vi.spyOn(bridge.sessions, 'folders').mockResolvedValue(['/home', '/override', '/notes'])
  const deliver = bridge.linear.start
  const start = vi.spyOn(bridge.linear, 'start')
  const read = await bridge.linear.preview(target)
  if (read.kind !== 'ok') throw new Error('Missing fixture preview')
  render(<App bridge={bridge} />)
  await choose('Reporting infrastructure')
  await click('Expand ENG-8')
  return { bridge, target, start, deliver, preview: read.value }
}

async function attach() {
  pasteFiles(box(), [new File(['abc'], 'report.txt', { type: 'text/plain' })])
  await screen.findByRole('button', { name: 'Remove report.txt' })
}

describe('Start a session in Linear', () => {
  it('sends exactly the previewed issue and freeform instructions twice and leaves Home’s open preference intact', async () => {
    const { bridge, start, preview } = await setup()
    const homeStart = vi.spyOn(bridge.sessions, 'start')
    const check = vi.spyOn(bridge.sessions, 'checkFolder')
    await open()
    expect(box()).toHaveFocus()
    expect(box()).toHaveAttribute('placeholder', 'What would you like the agent to do?')
    expect(screen.queryByRole('button', { name: 'Add to a shift' })).toBeNull()
    await click(/^Model:/)
    expect(screen.queryByRole('option', { name: /Pip/ })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'GPT-6.2 Sol' }))
    await click('View context')
    expect(screen.getByText(/session history/)).toHaveTextContent('Codex')
    expect(screen.getByText((_, el) => el?.textContent === preview.body)).toBeVisible()
    await click('Folder: section')
    await pick('override')
    await click('Permissions: Auto')
    await pickPermission('Full access')
    type('/model')
    await attach()
    await click('Send')
    expect(start).toHaveBeenCalledTimes(1)
    const first = start.mock.calls[0]![0]
    expect(first.review).toEqual(preview.review)
    expect(first.acceptMissing).toBe(false)
    expect(first.input).toMatchObject({
      provider: 'codex', model: 'gpt-6.2-sol', text: '/model', folder: '/override', permissionProfile: 'full',
      images: [{ name: 'report.txt', mediaType: 'text/plain', data: 'YWJj' }],
    })
    expect(first.input).not.toHaveProperty('parent')
    expect(first.input).not.toHaveProperty('command')
    expect(first.input).not.toHaveProperty('delegation')
    expect(check).toHaveBeenCalledWith('/override', '/model')
    const [row] = await bridge.sessions.list()
    const session = await bridge.sessions.thread({ type: 'run', id: row!.id })
    expect(session.thread?.items[0]).toMatchObject({ text: '/model\n\n' + preview.body, files: ['report.txt'] })
    expect(screen.getByRole('tab', { name: 'Linear' })).toHaveAttribute('aria-selected', 'true')
    expect(homeStart).not.toHaveBeenCalled()
    expect(button('Start session for ENG-12')).toHaveFocus()
    expect(await screen.findByText('Working')).toBeVisible()
    await open()
    expect(box()).toHaveValue('')
    expect(attachedFiles()).toEqual([])
    expect(button('Folder: section')).toBeVisible()
    await click('Folder: section')
    await pick('override')
    await click('Folder: override')
    await pick('section')
    type()
    await click('Send')
    expect(start.mock.calls[1]![0].requestId).not.toBe(first.requestId)
    expect(await bridge.sessions.list()).toHaveLength(2)
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Home' })) })
    expect(button('Folder: home')).toBeVisible()
    type('A Home session')
    await click('Send')
    expect(homeStart).toHaveBeenCalledOnce()
    expect(await bridge.settings.get('ui.selected')).toMatch(/^session:run:/)
  })

  it('keeps separate drafts and ignores a late preview when switching between leaf and parent', async () => {
    const { bridge, start } = await setup()
    const pending = deferred<Read<Preview>>()
    vi.spyOn(bridge.linear, 'preview').mockReturnValueOnce(pending.promise)
    await open()
    type()
    await attach()
    expect(button('Send')).toBeDisabled()
    await open(8)
    expect(box()).toHaveValue('')
    expect(attachedFiles()).toEqual([])
    type('Parent work')
    await act(async () => pending.resolve({ kind: 'denied', message: 'Old result' }))
    await click('Send')
    expect(start.mock.calls[0]![0].review.target.issueId).toMatch(/0008$/)
    await open()
    expect(box()).toHaveValue(prompt)
    expect(attachedFiles()).toEqual(['Remove report.txt'])
  })

  it.each(['Home', 'another issue'])('flags revised criteria before sending a draft after visiting %s', async destination => {
    const { bridge, start, preview } = await setup()
    const revised = {
      ...preview, body: 'New criterion',
      review: { ...preview.review, hashes: { ...preview.review.hashes, description: 'new' } },
    }
    await open()
    await click('View context')
    type()
    if (destination === 'Home') await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Home' })) })
    else await open(8)
    vi.spyOn(bridge.linear, 'preview').mockResolvedValueOnce({ kind: 'ok', value: revised })
    if (destination === 'Home') await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Linear' })) })
    else await open()
    expect(box()).toHaveValue(prompt)
    expect(screen.getByText(/changed.*description/i)).toBeVisible()
    expect(screen.getByText('New criterion')).toBeVisible()
    expect(start).not.toHaveBeenCalled()
    start.mockResolvedValueOnce({ kind: 'ok', value: { kind: 'created', runId: 'run-1' } })
    await click('Send')
    expect(start.mock.calls[0]![0].review).toEqual(revised.review)
    await open()
    expect(screen.queryByText(/changed in Linear/i)).toBeNull()
  })

  it('holds edits, files and extra folders for a changed criterion, then requires explicit approval of that revision’s omissions', async () => {
    const { start, preview } = await setup()
    const review = { ...preview.review, hashes: { description: 'new' } }
    const revised = { ...preview, review, body: 'New criterion', missing: ['comments'] }
    start.mockResolvedValueOnce({ kind: 'ok', value: { kind: 'changed', sections: ['description'], preview: revised } })
    await open()
    type()
    await attach()
    await click('Add')
    await pick('Add folder')
    await pick('notes')
    await click('Send')
    expect(box()).toHaveValue(prompt)
    expect(screen.getByText(/changed.*description/i)).toBeVisible()
    expect(screen.getByText(/comments/)).toBeVisible()
    expect(screen.getByText('New criterion')).toBeVisible()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(start).toHaveBeenCalledOnce()
    await click('Send with available context')
    expect(start.mock.calls[1]![0]).toMatchObject({ review, acceptMissing: true, input: {
      extraFolders: ['/notes'], text: prompt, images: [{ name: 'report.txt' }],
    } })
    // The fixture returns the complete, different revision. Consent cannot carry over.
    await click('Send')
    expect(start.mock.calls[2]![0].acceptMissing).toBe(false)
  })

  it('retries a partial read and runs the usual wrong-folder check before sending', async () => {
    const { bridge, start, preview } = await setup()
    vi.spyOn(bridge.linear, 'preview').mockResolvedValueOnce({ kind: 'ok', value: { ...preview, missing: ['links'] } })
    vi.spyOn(bridge.sessions, 'checkFolder').mockResolvedValueOnce('/override')
    await open()
    type()
    expect(button('Send with available context')).toBeVisible()
    await click('Retry context')
    await click('Send')
    expect(start).not.toHaveBeenCalled()
    await click('Start in override')
    expect(start.mock.calls[0]![0]).toMatchObject({ acceptMissing: false, input: { folder: '/override' } })
    expect(await bridge.settings.get('linear.folder')).toBe('/section')
  })

  it('keeps the draft through a failed read and a partial send, and retries only with the reviewed hashes', async () => {
    const { bridge, start, preview } = await setup()
    vi.spyOn(bridge.linear, 'preview').mockRejectedValueOnce(new Error('Network error'))
    await open()
    type()
    expect(button('Send')).toBeDisabled()
    await click('Retry context')
    const review = { ...preview.review, hashes: { comments: 'missing' } }
    start.mockResolvedValueOnce({ kind: 'ok', value: {
      kind: 'partial', preview: { ...preview, missing: ['comments'], review },
    } })
    await click('Send')
    expect(box()).toHaveValue(prompt)
    await click('Send with available context')
    expect(start.mock.calls[1]![0]).toMatchObject({ review, acceptMissing: true })
  })

  it('expires a held folder choice when the user retries a partial review', async () => {
    const { bridge, start, preview } = await setup()
    vi.spyOn(bridge.linear, 'preview')
      .mockResolvedValueOnce({ kind: 'ok', value: { ...preview, missing: ['comments'] } })
      .mockResolvedValueOnce({ kind: 'ok', value: { ...preview, missing: ['links'] } })
    vi.spyOn(bridge.sessions, 'checkFolder').mockResolvedValueOnce('/override')
    await open()
    type()
    await click('Send with available context')
    expect(button('Keep section')).toBeVisible()
    await click('Retry context')
    expect(screen.getByText(/links/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Keep section' })).toBeNull()
    expect(start).not.toHaveBeenCalled()
  })

  it.each(['/override', null])('discards a late folder check (%s) after reopening an issue with a new review', async suggestion => {
    const { bridge, start, preview } = await setup()
    const check = deferred<string | null>()
    vi.spyOn(bridge.sessions, 'checkFolder').mockReturnValueOnce(check.promise)
    await open()
    type()
    await click('Send')
    const review = { ...preview.review, hashes: { comments: 'missing' } }
    vi.spyOn(bridge.linear, 'preview').mockResolvedValueOnce({ kind: 'ok', value: { ...preview, review, missing: ['comments'] } })
    await open()
    expect(button('Send with available context')).toBeDisabled()
    await act(async () => check.resolve(suggestion))
    expect(screen.queryByRole('button', { name: 'Keep section' })).toBeNull()
    expect(start).not.toHaveBeenCalled()
    await click('Send with available context')
    expect(start.mock.calls[0]![0]).toMatchObject({ review, acceptMissing: true })
  })

  it('requires an explicit replacement for a missing root and remembers it across projects separately from Home', async () => {
    const { bridge, target } = await setup()
    vi.spyOn(bridge.sessions, 'goneFolders').mockResolvedValueOnce(['/section'])
    await open()
    type()
    expect(button('Send')).toBeDisabled()
    await click('Folder: Choose folder')
    expect(screen.queryByRole('menuitem', { name: 'Scratch' })).toBeNull()
    await pick('override')
    expect(await bridge.settings.get('linear.folder')).toBe('/section')
    await click('Use as default')
    expect(await bridge.settings.get('composer.folder')).toBe('/home')
    expect(await bridge.settings.get('linear.folder')).toBe('/override')
    await choose(second.name)
    await click('Unpin Reporting infrastructure')
    expect(box()).toBeVisible()
    expect(button('Folder: override')).toBeVisible()
    await choose('Reporting infrastructure')
    await open()
    expect(button('Folder: override')).toBeVisible()
  })

  it('clears denied context and restores only the original account’s draft after reconnection', async () => {
    const { bridge, target, start, preview } = await setup()
    await open()
    type()
    await click('View context')
    start.mockResolvedValueOnce({ kind: 'denied', message: 'Cannot access this issue' })
    await click('Send')
    expect(screen.getByText('Cannot access this issue')).toBeVisible()
    expect(screen.queryByText('Update exports')).toBeNull()
    expect(screen.queryByText((_, el) => el?.textContent === preview.body)).toBeNull()
    const other = { ...target, userId: second.id }
    vi.spyOn(bridge.linear, 'catalog').mockResolvedValueOnce({
      kind: 'ok', value: { scope: { userId: other.userId, workspaceId: other.workspaceId }, projects: [preview.detail.project] },
    })
    vi.spyOn(bridge.linear, 'issues').mockResolvedValueOnce({ kind: 'ok', value: [preview.detail.issue] })
    vi.spyOn(bridge.linear, 'preview').mockResolvedValueOnce({ kind: 'ok', value: { ...preview, review: { ...preview.review, target: other } } })
    await click('Retry')
    await choose('Reporting infrastructure')
    if (screen.queryByRole('button', { name: 'Expand ENG-8' })) await click('Expand ENG-8')
    await open()
    expect(box()).toHaveValue('')
    await click('Refresh')
    await open()
    expect(box()).toHaveValue(prompt)
  })

  it('lets me remove a rejected PDF and send the same draft without retrying a lost receipt', async () => {
    const { bridge } = await setup()
    await open()
    type()
    pasteFiles(box(), [new File(['abc'], 'bad.pdf', { type: 'application/pdf' })])
    await screen.findByRole('button', { name: 'Remove bad.pdf' })
    await click('Send')
    expect(screen.getByRole('alert')).toHaveTextContent(/not a PDF/i)
    expect(box()).toHaveValue(prompt)
    expect(await bridge.sessions.list()).toEqual([])
    await click('Remove bad.pdf')
    expect(screen.queryByRole('alert')).toBeNull()
    await click('Send')
    expect(await bridge.sessions.list()).toMatchObject([{ firstMessage: prompt }])
  })

  it('reconciles a lost receipt with the original request, even after closing and editing the draft', async () => {
    const { bridge, start, deliver, preview } = await setup()
    const lost = deferred<Read<Outcome>>()
    start.mockImplementationOnce(async request => { await deliver(request); return lost.promise })
    await open()
    await click('Folder: section')
    await pick('override')
    await click('Permissions: Auto')
    await pickPermission('Full access')
    type()
    await click('Send')
    expect(button('Send')).toBeDisabled()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(await bridge.sessions.list()).toHaveLength(1)
    // ComposerShell accepts files for a later message during a pending send.
    await attach()
    await act(async () => lost.reject(new Error('Disconnected')))
    await click('Close')
    await open()
    type('Next session')
    await click('Permissions: Full access')
    await pickPermission('Auto')
    expect(button('Folder: section')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent(/Claude.*\/override.*Full access/)
    expect(button('Send')).toBeDisabled()
    await click('Retry send')
    expect(start).toHaveBeenCalledTimes(2)
    expect(start.mock.calls[1]![0]).toEqual(start.mock.calls[0]![0])
    expect(await bridge.sessions.list()).toHaveLength(1)
    vi.spyOn(bridge.linear, 'preview').mockResolvedValueOnce({ kind: 'ok', value: {
      ...preview, body: 'Revised criterion', review: { ...preview.review, hashes: { ...preview.review.hashes, description: 'new' } },
    } })
    await open()
    expect(box()).toHaveValue('Next session')
    expect(attachedFiles()).toEqual(['Remove report.txt'])
    expect(screen.getByText(/changed.*description/i)).toBeVisible()
    expect(screen.getByText('Revised criterion')).toBeVisible()
  })

  it.each(['open another issue', 'close'])('cancels a pending follow when I %s', async action => {
    const { bridge, start, target } = await setup()
    const catalog = await bridge.linear.catalog()
    const late = deferred<typeof catalog>()
    vi.spyOn(bridge.linear, 'catalog').mockReturnValueOnce(late.promise)
    start.mockResolvedValueOnce({ kind: 'ok', value: { kind: 'moved', target: { ...target, projectId: second.id } } })
    await open()
    type()
    await click('Send')
    await click('Follow issue')
    if (action === 'close') await click('Close')
    else {
      await open(8)
      type('Parent draft')
    }
    await act(async () => late.resolve(catalog))
    expect(screen.getByRole('region', { name: 'Reporting infrastructure' })).toBeVisible()
    expect(JSON.parse((await bridge.settings.get(`linear.${target.workspaceId}.${target.userId}.stack`))!).pins).toEqual([target.projectId])
    expect(button('Refresh')).toBeEnabled()
    if (action === 'close') expect(screen.queryByRole('combobox', { name: 'Message' })).toBeNull()
    else expect(box()).toHaveValue('Parent draft')
  })

  it('keeps the new draft when a follow is waiting for destination folds', async () => {
    const { bridge, start, target } = await setup()
    const account = `linear.${target.workspaceId}.${target.userId}`
    const folds = deferred<string | null>()
    const destination = account + '.' + second.id + '.view'
    const get = bridge.settings.get
    const settings = vi.spyOn(bridge.settings, 'get').mockImplementation(key => key === destination ? folds.promise : get(key))
    start.mockResolvedValueOnce({ kind: 'ok', value: { kind: 'moved', target: { ...target, projectId: second.id } } })
    await open()
    type()
    await click('Send')
    await click('Follow issue')
    expect(settings).toHaveBeenCalledWith(destination)
    await open(8)
    type('Parent draft')
    await act(async () => folds.resolve(null))
    expect(box()).toHaveValue('Parent draft')
    expect(screen.getByRole('region', { name: 'Reporting infrastructure' })).toBeVisible()
    expect(JSON.parse((await bridge.settings.get(account + '.stack'))!).pins).toEqual([target.projectId])
    expect(button('Refresh')).toBeEnabled()
  })

  it('keeps the second issue open with its unsent text after the first issue loses its receipt', async () => {
    const { bridge, start, deliver } = await setup()
    const lost = deferred<Read<Outcome>>()
    start.mockImplementationOnce(async request => { await deliver(request); return lost.promise })
    await open()
    type()
    await click('Send')
    await open(8)
    type('Parent draft')
    await act(async () => lost.reject(new Error('Disconnected')))
    expect(box()).toHaveValue('Parent draft')
    expect(box()).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Retry send' })).toBeNull()
    await open()
    expect(box()).toHaveValue(prompt)
    await click('Retry send')
    expect(start.mock.calls[1]![0]).toEqual(start.mock.calls[0]![0])
    expect(await bridge.sessions.list()).toHaveLength(1)
    await open(8)
    expect(box()).toHaveValue('Parent draft')
    await click('Close')
    expect(button('Start session for ENG-8')).toHaveFocus()
  })

  it('focuses the project picker when the launch row is no longer shown', async () => {
    await setup()
    await open()
    type()
    await click('Collapse ENG-8')
    expect(screen.queryByRole('button', { name: 'Start session for ENG-12' })).toBeNull()
    await click('Close')
    expect(project()).toHaveFocus()
    await click('Expand ENG-8')
    await open()
    expect(box()).toHaveValue(prompt)
  })

  it('reloads an already included destination when following a moved issue', async () => {
    const { bridge, target, start, preview } = await setup()
    await choose(second.name)
    const destination = () => within(screen.getByRole('region', { name: second.name }))
    expect(destination().getByText('No issues in this project.')).toBeVisible()
    const moved = { ...target, projectId: second.id }
    const issue = { ...preview.detail.issue, projectId: second.id, parent: null }
    start.mockResolvedValueOnce({ kind: 'ok', value: { kind: 'moved', target: moved } })
    await open()
    type()
    await click('Send')
    const fresh = deferred<Read<typeof issue[]>>()
    const issues = vi.spyOn(bridge.linear, 'issues').mockReturnValueOnce(fresh.promise)
    const read = bridge.linear.preview
    vi.spyOn(bridge.linear, 'preview').mockImplementation(at => at.issueId === moved.issueId ? Promise.resolve({ kind: 'ok', value: {
      ...preview, review: { ...preview.review, target: moved }, detail: { ...preview.detail, issue, project: second },
    } }) : read(at))
    await click('Follow issue')
    const { issueId: _issueId, ...project } = moved
    expect(issues).toHaveBeenCalledExactlyOnceWith(project)
    expect(screen.queryByText(/no longer in this project/)).toBeNull()
    expect(box()).toHaveValue(prompt)
    await act(async () => fresh.resolve({ kind: 'ok', value: [issue] }))
    expect(destination().getByRole('button', { name: 'Update exports' }).closest('li')).toHaveAttribute('aria-current', 'location')
    expect(screen.getAllByRole('button', { name: 'Start session for ENG-12' })).toHaveLength(1)
    expect(box()).toHaveValue(prompt)
    expect(button('Send')).toBeEnabled()
  })

  it('follows a move with the original draft and a late send never pulls the user away from another project', async () => {
    const { bridge, target, start, preview } = await setup()
    const moved = { ...target, projectId: second.id }
    const issue = { ...preview.detail.issue, projectId: second.id, parent: null }
    const late = deferred<Read<Outcome>>()
    start.mockResolvedValueOnce({ kind: 'ok', value: { kind: 'moved', target: moved } }).mockReturnValueOnce(late.promise)
    await open()
    type()
    await click('Send')
    vi.spyOn(bridge.linear, 'issues').mockResolvedValueOnce({ kind: 'ok', value: [issue] })
    vi.spyOn(bridge.linear, 'resolve').mockResolvedValueOnce({ kind: 'ok', value: [issue] })
    const read = bridge.linear.preview
    vi.spyOn(bridge.linear, 'preview').mockImplementation(at => at.issueId === moved.issueId ? Promise.resolve({ kind: 'ok', value: {
      ...preview, review: { ...preview.review, target: moved }, detail: { ...preview.detail, issue, project: second },
    } }) : read(at))
    await click('Follow issue')
    expect(screen.getByRole('region', { name: second.name })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Update exports' }).closest('li')).toHaveAttribute('aria-current', 'location')
    expect(box()).toHaveValue(prompt)
    await click('Send')
    expect(start.mock.calls[1]![0].review.target).toEqual(moved)
    await open(8)
    type('New selection')
    await act(async () => late.resolve({ kind: 'ok', value: { kind: 'created', runId: 'run-1' } }))
    expect(screen.getByRole('region', { name: 'Reporting infrastructure' })).toBeVisible()
    expect(box()).toHaveValue('New selection')
  })
})
