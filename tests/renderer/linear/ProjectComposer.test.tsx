import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { App } from '../../../src/renderer/App'
import { createFixtureBridge, DOT_PREVIEWS, sampleSeed } from '../../../src/renderer/fixtures/orbit.fixture'
import { ProjectComposer } from '../../../src/renderer/linear/ProjectComposer'
import { useLinearProject } from '../../../src/renderer/linear/useLinearProject'
import { AgentsProvider } from '../../../src/renderer/state/useAgents'
import { LINEAR_CONTEXT_TOO_LARGE, type ProjectOutcome, type Read } from '../../../src/shared/linear'
import type { OrbitBridge } from '../../../src/shared/types'
import { deferred } from '../../deferred'

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))

const prompt = 'Review the rollout'
const first = 'Reporting infrastructure'
const second = { id: '10000000-0000-4000-8000-000000000005', key: 'P-2', name: 'Release' }
const projectUrl = 'https://linear.app/example/project/release/overview'
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = async (name: string | RegExp) => act(async () => { fireEvent.click(button(name)) })
const box = () => screen.getByRole('combobox', { name: 'Message' })
const type = (text = prompt) => fireEvent.change(box(), { target: { value: text } })
const open = () => click('New session')
const choose = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name: 'Projects' }))
  await act(async () => { fireEvent.click(screen.getByRole('option', { name })) })
}

async function fixture(options: { missingMilestones?: boolean; codexMissing?: boolean } = {}) {
  const linear = sampleSeed().linear!
  linear.catalog.projects.push(second)
  linear.projectDetails!.push({ project: second, url: projectUrl, description: '', status: 'Planned', milestones: [] })
  if (options.missingMilestones) linear.projectDetails![0]!.milestones = null
  const bridge = createFixtureBridge({
    linear,
    dot: DOT_PREVIEWS.ready,
    agents: { claude: 'installed', codex: options.codexMissing ? 'missing' : 'installed', gemini: 'installed' },
    settings: {
      'agent.preferred': 'claude', 'ui.selected': 'linear', 'composer.openStarted': 'open',
      'composer.folder': '/home', 'linear.folder': '/section',
    },
  })
  vi.spyOn(bridge.sessions, 'folders').mockResolvedValue(['/home', '/override'])
  const target = { ...linear.catalog.scope, projectId: linear.catalog.projects[0]!.id }
  const result = await bridge.linear.projectPreview(target)
  if (result.kind !== 'ok') throw new Error('Missing fixture preview')
  const deliver = bridge.linear.startProject
  const startProject = vi.spyOn(bridge.linear, 'startProject')
  return { bridge, target, startProject, deliver, preview: result.value }
}

async function setup(options?: Parameters<typeof fixture>[0]) {
  const result = await fixture(options)
  render(<App bridge={result.bridge} />)
  await choose(first)
  return result
}

function ExplicitLaunchers({ bridge }: { bridge: OrbitBridge }) {
  const state = useLinearProject(bridge, true)
  const { catalog, projects, draft } = state
  return (
    <AgentsProvider bridge={bridge}>
      {projects.map(project => <span key={project.id}>Visible project: {project.name}</span>)}
      {catalog?.projects.map(({ id, name }) => (
        <button key={id} onClick={() => state.openProjectDraft({ ...catalog.scope, projectId: id })}>Start in {name}</button>
      ))}
      {draft?.kind === 'project' && <ProjectComposer key={draft.key} bridge={bridge} state={state} draft={draft} />}
    </AgentsProvider>
  )
}

describe('Start a project session in Linear', () => {
  it('opens the requested project draft while a different project is visible', async () => {
    const { bridge, target } = await fixture()
    await bridge.settings.set(`linear.${target.workspaceId}.${target.userId}.project`, target.projectId)
    const { result } = renderHook(() => useLinearProject(bridge, true))
    await waitFor(() => expect(result.current.pages.get(target.projectId)?.updatedAt).toBeTruthy())
    act(() => { result.current.openProjectDraft({ ...target, projectId: second.id }) })
    expect(result.current.projects[0]?.id).toBe(target.projectId)
    expect(result.current.draft?.target.projectId).toBe(second.id)
  })

  it('a late folder check cannot send the previous project', async () => {
    const { bridge, target, startProject, preview } = await fixture()
    await bridge.settings.set(`linear.${target.workspaceId}.${target.userId}.project`, target.projectId)
    render(<ExplicitLaunchers bridge={bridge} />)
    await screen.findByText('Visible project: ' + first)
    const check = deferred<string | null>()
    const checkFolder = vi.spyOn(bridge.sessions, 'checkFolder').mockReturnValueOnce(check.promise)
    await click('Start in ' + first)
    expect(box()).toHaveFocus()
    expect(box()).toHaveValue('')
    await click('View context')
    expect(screen.getByText((_, el) => el?.textContent === preview.body)).toBeVisible()
    type()
    await click('Send')
    expect(checkFolder).toHaveBeenCalledWith('/section', prompt)
    await click('Start in ' + second.name)
    expect(screen.getByText('Visible project: ' + first)).toBeVisible()
    const editorB = box()
    await act(async () => check.resolve(null))
    expect(startProject).not.toHaveBeenCalled()
    expect(editorB).toHaveValue('')
    type('Check the release')
    await click('Send')
    expect(startProject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      review: expect.objectContaining({ target: expect.objectContaining({ projectId: second.id }) }),
    }))
    await click('Start in ' + first)
    const reopenedEditorA = box()
    expect(reopenedEditorA).toHaveValue('Review the rollout')
  })

  it('sends the verified reference in Codex and opens a single card in the selected project', async () => {
    const { bridge, startProject, preview } = await setup()
    const homeStart = vi.spyOn(bridge.sessions, 'start')
    const issueStart = vi.spyOn(bridge.linear, 'start')
    await open()
    expect(screen.queryByRole('button', { name: /^Delegation:/ })).toBeNull()
    await click(/^Model:/)
    expect(screen.queryByRole('option', { name: /Opus|Gemini|Pip/ })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'More' }))
    expect(screen.queryByRole('option', { name: /Sonnet|Gemini|Pip/ })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'GPT-6.2 Sol' }))
    await click('Folder: section')
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'override' })) })
    await click('Permissions: Auto')
    await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'Full access' })) })
    type('/model')
    await click('Send')
    expect(startProject).toHaveBeenCalledOnce()
    expect(startProject.mock.calls[0]![0]).toMatchObject({
      review: preview.review, acceptMissing: false,
      input: { provider: 'codex', model: 'gpt-6.2-sol', text: '/model', folder: '/override', permissionProfile: 'full' },
    })
    expect(homeStart).not.toHaveBeenCalled()
    expect(issueStart).not.toHaveBeenCalled()
    expect(await bridge.settings.get('agent.preferred')).toBe('claude')
    expect(await bridge.settings.get('composer.folder')).toBe('/home')
    expect(await bridge.settings.get('composer.permission')).toBeNull()
    const [row] = await bridge.sessions.list()
    const thread = await bridge.sessions.thread({ type: 'run', id: row!.id })
    expect(thread.thread?.items[0]).toMatchObject({ text: '/model\n\n' + preview.body })
    const section = within(screen.getByRole('region', { name: 'Project sessions' }))
    expect(section.getAllByText('Working')).toHaveLength(1)
    expect(screen.getByRole('region', { name: first })).toBeVisible()
    expect(screen.queryByRole('combobox', { name: 'Message' })).toBeNull()
    expect(button('New session')).toHaveFocus()
    const card = section.getByRole('button', { name: 'Open /model' })
    await act(async () => { fireEvent.click(card) })
    await click('Linear')
    expect(screen.getByRole('region', { name: first })).toBeVisible()
    await open()
    expect(box()).toHaveValue('')
    await click('Close')
    expect(button('New session')).toHaveFocus()
    await click('Expand ENG-8')
    await click('Start session for ENG-12')
    type('Review this issue')
    await click('Send')
    expect(issueStart.mock.calls[0]![0].input.provider).toBe('claude')
  })

  it('retries the original request after a lost receipt without showing changed context or adding another card', async () => {
    const { bridge, startProject, deliver, preview } = await setup()
    const lost = deferred<Read<ProjectOutcome>>()
    startProject.mockImplementationOnce(async request => { await deliver(request); return lost.promise })
    await open()
    await click('View context')
    type()
    await click('Send')
    expect(button('Send')).toBeDisabled()
    expect(await bridge.sessions.list()).toHaveLength(1)
    await act(async () => lost.reject(new Error('Disconnected')))
    const deliveryCaptionWhileUncertain = screen.queryByText(/Codex receives this context/)
    await click('Close')
    const revised = {
      ...preview, review: { ...preview.review, hashes: { ...preview.review.hashes, issues: 'a'.repeat(64) } },
      body: 'Project reference after delivery', missing: ['milestones'],
    }
    const projectPreview = vi.spyOn(bridge.linear, 'projectPreview').mockResolvedValue({ kind: 'ok', value: revised })
    await open()
    type('Next session')
    expect(projectPreview).toHaveBeenCalledOnce()
    expect(screen.queryByText(revised.body)).toBeNull()
    expect(button('Send')).toBeDisabled()
    expect(screen.queryByRole('button', { name: /View context|Hide context|Send with available context/ })).toBeNull()
    expect(deliveryCaptionWhileUncertain).toBeNull()
    expect(screen.queryByText(/Changed in Linear/)).toBeNull()
    await click('Retry send')
    expect(startProject).toHaveBeenCalledTimes(2)
    expect(startProject.mock.calls[1]![0]).toEqual(startProject.mock.calls[0]![0])
    const rows = await bridge.sessions.list()
    expect(rows).toHaveLength(1)
    const thread = await bridge.sessions.thread({ type: 'run', id: rows[0]!.id })
    expect(thread.thread?.items[0]).toMatchObject({ text: prompt + '\n\n' + preview.body })
    expect(within(screen.getByRole('region', { name: 'Project sessions' })).getAllByText('Working')).toHaveLength(1)
    await open()
    expect(box()).toHaveValue('Next session')
    expect(screen.getByText(/Changed in Linear.*issues/)).toBeVisible()
    expect(screen.getByText(revised.body)).toBeVisible()
  })

  it('requires a fresh send after a changed preview and explicit approval for missing milestones', async () => {
    const { bridge, startProject, preview } = await setup({ missingMilestones: true })
    const revised = {
      ...preview, review: { ...preview.review, hashes: { ...preview.review.hashes, issues: 'a'.repeat(64) } },
      body: 'Updated project reference',
    }
    startProject.mockResolvedValueOnce({ kind: 'ok', value: { kind: 'changed', preview: revised, sections: ['issues'] } })
    await open()
    type()
    expect(screen.getByText(/Unavailable from Linear.*milestones/)).toBeVisible()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(startProject).not.toHaveBeenCalled()
    await click('Send with available context')
    expect(button('Retry')).toBeVisible()
    expect(screen.getByText(/changed in Linear.*issues/i)).toBeVisible()
    expect(screen.getByText(revised.body)).toBeVisible()
    expect(box()).toHaveValue(prompt)
    expect(startProject).toHaveBeenCalledOnce()
    await click('Send with available context')
    expect(startProject.mock.calls[1]![0]).toMatchObject({ review: revised.review, acceptMissing: true })
    await click('Retry')
    expect(await bridge.sessions.list()).toEqual([])
    await click('Send with available context')
    expect(startProject.mock.calls[2]![0]).toMatchObject({ review: preview.review, acceptMissing: true })
    expect(await bridge.sessions.list()).toHaveLength(1)
  })

  it('holds an oversized project on preview and send and links to the verified project', async () => {
    const { bridge, startProject } = await setup()
    const oversize = { kind: 'transient' as const, message: LINEAR_CONTEXT_TOO_LARGE, projectUrl }
    vi.spyOn(bridge.linear, 'projectPreview').mockResolvedValueOnce(oversize)
    const link = vi.spyOn(bridge, 'openExternal').mockResolvedValue(undefined)
    await choose(second.name)
    await act(async () => fireEvent.click(within(screen.getByRole('region', { name: second.name })).getByRole('button', { name: 'New session' })))
    type()
    expect(screen.getByText(LINEAR_CONTEXT_TOO_LARGE)).toBeVisible()
    expect(button('Send')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Send with available context' })).toBeNull()
    await click('Open project in Linear')
    expect(link).toHaveBeenCalledWith(projectUrl)
    await click('Retry')
    startProject.mockResolvedValueOnce(oversize)
    await click('View context')
    expect(screen.getByText(/No issues\./)).toBeVisible()
    await click('Send')
    expect(button('Send')).toBeDisabled()
    expect(box()).toHaveValue(prompt)
    expect(screen.getByText(LINEAR_CONTEXT_TOO_LARGE)).toBeVisible()
    expect(screen.queryByText(/No issues\./)).toBeNull()
    expect(button('Open project in Linear')).toBeVisible()
  })

  it('keeps the draft on access loss and isolates it by Linear account', async () => {
    const { bridge, target, startProject, preview } = await setup()
    await open()
    type()
    await click('View context')
    startProject.mockResolvedValueOnce({ kind: 'denied', message: 'Cannot access this project.' })
    await click('Send')
    expect(screen.getByText('Cannot access this project.')).toBeVisible()
    expect(screen.queryByText(first)).toBeNull()
    expect(screen.queryByText(/Consolidate the queries/)).toBeNull()
    const catalog = await bridge.linear.catalog()
    if (catalog.kind !== 'ok') throw new Error('Missing fixture catalog')
    const scope = { ...catalog.value.scope, userId: second.id }
    vi.spyOn(bridge.linear, 'catalog').mockResolvedValueOnce({ kind: 'ok', value: { ...catalog.value, scope, book: undefined } })
    vi.spyOn(bridge.linear, 'issues').mockResolvedValueOnce({ kind: 'ok', value: [] })
    vi.spyOn(bridge.linear, 'projectPreview').mockResolvedValueOnce({ kind: 'ok', value: {
      ...preview, review: { ...preview.review, target: { ...preview.review.target, ...scope } },
    } })
    await click('Retry')
    await choose(first)
    await open()
    expect(box()).toHaveValue('')
    await click('Refresh')
    await open()
    expect(box()).toHaveValue(prompt)
    expect((await bridge.linear.projectPreview(target)).kind).toBe('ok')
  })

  it('holds new project launches while Codex is unavailable', async () => {
    const { startProject } = await setup({ codexMissing: true })
    await open()
    type()
    expect(screen.getByText(/Codex is unavailable/)).toBeVisible()
    expect(button('Send')).toBeDisabled()
    expect(startProject).not.toHaveBeenCalled()
  })

  it('does not offer an incomplete issue tree and retries the whole project', async () => {
    const { bridge, startProject, preview } = await setup()
    vi.spyOn(bridge.linear, 'projectPreview').mockResolvedValueOnce({
      kind: 'transient', message: 'Could not load every issue page.',
    })
    await open()
    type()
    expect(screen.getByText('Could not load every issue page.')).toBeVisible()
    expect(button('Send')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Send with available context' })).toBeNull()
    await click('Retry')
    expect(box()).toHaveValue(prompt)
    await click('Send')
    expect(startProject.mock.calls[0]![0]).toMatchObject({ review: preview.review, acceptMissing: false })
  })
})
