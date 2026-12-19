import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ManagedAgents } from '../../src/renderer/agents/ManagedAgents'
import { REVIEWER, type PortableBridge, type AgentDraft, type DraftList } from '../../src/shared/portableAgents'
import type { ManagedBridge, ManagedState } from '../../src/shared/managedRuns'
import type { ChangeEvent } from '../../src/shared/types'

function mount(managed?: ManagedBridge) {
  const listeners = new Set<(event: ChangeEvent) => void>()
  const change = (event: ChangeEvent) => listeners.forEach((listener) => listener(event))
  const drafts: AgentDraft[] = []
  const localSchedules: NonNullable<DraftList['localSchedules']> = {}
  const api: PortableBridge = {
    managed,
    list: vi.fn(async () => ({ drafts: [...drafts], problems: [], model: 'test-model', localSchedules: { ...localSchedules } })),
    save: vi.fn(),
    history: vi.fn(),
    archive: vi.fn(async ({ id }) => {
      const index = drafts.findIndex((d) => d.id === id)
      if (index < 0) throw new Error('Unknown agent')
      drafts.splice(index, 1)
      change({ kind: 'portable', archivedId: id })
    }),
    openHost: vi.fn(),
    importFile: vi.fn(async () => REVIEWER),
    exportFile: vi.fn(async () => true),
    generate: vi.fn(async () => REVIEWER),
    preview: vi.fn(async () => [
      { actual: 'flag', reason: 'Regression' },
      { actual: 'flag', reason: 'Unexpected' },
    ]),
  }
  const openRun = vi.fn()
  render(
    <ManagedAgents
      api={api}
      onNew={vi.fn()}
      openRun={openRun}
      onChange={(cb) => {
        listeners.add(cb)
        return () => void listeners.delete(cb)
      }}
    />,
  )
  return {
    api,
    openRun,
    refresh: () => act(async () => change({ kind: 'managed' })),
    async scheduleRow(time: string | null) {
      localSchedules.a = time === null ? null : { time, cadence: 'daily' }
      await act(async () => change({ kind: 'portable' }))
    },
    async chatDraft(definition: AgentDraft['definition'] = REVIEWER, imported?: true) {
      drafts.push({ id: drafts.length ? String(drafts.length + 1) : 'a', revision: 1, definition, imported, updatedAt: '2026-12-17T00:00:00Z' })
      await act(async () => change({ kind: 'portable' }))
    },
  }
}
const click = async (text: string) => fireEvent.click(await screen.findByText(text))

it('opens a chat draft, sends only on request, clears stale results and keeps the host mapping out of exports', async () => {
  const { api, chatDraft } = mount()
  const section = within(screen.getByRole('region', { name: 'Orbit Managed' }))
  expect(section.getByRole('heading', { name: 'Orbit Managed' })).toBeInTheDocument()
  expect(section.getByText('0')).toBeInTheDocument()
  await chatDraft()
  expect(section.getByText('1')).toBeInTheDocument()
  fireEvent.click(section.getByText(REVIEWER.name))
  expect(api.preview).not.toHaveBeenCalled()
  await click('Test examples')
  await screen.findByText(/Mismatch/)
  expect(api.preview).toHaveBeenCalledWith(REVIEWER, 'test-model')
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New title' } })
  expect(screen.queryByText(/Mismatch/)).toBeNull()
  await click('Compare hosts')
  await screen.findByText(/No subscription created/)
  fireEvent.change(screen.getByPlaceholderText('owner/repository'), { target: { value: 'example/private' } })
  await screen.findByText('Copy instructions')
  expect(api.openHost).not.toHaveBeenCalled()
  await click('Back to draft')
  await click('Export')
  await click('Save JSON file')
  await waitFor(() => expect(api.exportFile).toHaveBeenCalledWith({ ...REVIEWER, name: 'New title' }))
  expect(api.save).not.toHaveBeenCalled()
})

it('keeps diff lines separate when editing an imported example', async () => {
  const { api } = mount()
  await click('Import')
  await screen.findByLabelText('Example 1')
  const diff = '@@ login @@\n-validateExpiry()\n+return session'
  fireEvent.change(screen.getByLabelText('Example 1'), { target: { value: diff } })
  await click('Save draft')
  await waitFor(() => expect(api.save).toHaveBeenCalledWith(
    expect.objectContaining({ examples: [{ input: diff, expect: 'flag' }, REVIEWER.examples[1]] }),
    undefined,
    true,
  ))
})

it('edits and exports an interview draft without inventing a trigger, host or reviewer tests', async () => {
  const { api } = mount()
  const plan = { schemaVersion: 2 as const, name: 'Escalations', instructions: 'Summarize each escalation for me.' }
  vi.mocked(api.importFile).mockResolvedValueOnce(plan)
  await click('Import')
  const input = await screen.findByLabelText('Instructions')
  expect(screen.queryByText('Examples')).toBeNull()
  expect(screen.queryByText('Compare hosts')).toBeNull()
  expect(screen.queryByText(/GitHub/)).toBeNull()
  const instructions = 'Summarize urgent messages and propose a response.'
  fireEvent.change(input, { target: { value: instructions } })
  await click('Export')
  await click('Save JSON file')
  await click('Save draft')
  expect(api.exportFile).toHaveBeenCalledWith({ ...plan, instructions })
  expect(api.save).toHaveBeenCalledWith({ ...plan, instructions }, undefined, true)
})

it('preserves unsupported imports for inspection without preview or setup and asks before discarding', async () => {
  const { api } = mount()
  vi.mocked(api.importFile).mockResolvedValueOnce({ ...REVIEWER, continuity: 'persistent' })
  await click('Import')
  await screen.findByText('Compare hosts')
  expect(screen.queryByText('Test examples')).toBeNull()
  await click('Compare hosts')
  await screen.findByText(/Unsupported requirements/)
  expect(screen.queryByPlaceholderText('owner/repository')).toBeNull()
  await click('Back to draft')
  await click('Cancel')
  await click('Discard changes')
  expect(api.save).not.toHaveBeenCalled()
  expect(api.preview).not.toHaveBeenCalled()
})

const PLAN = { schemaVersion: 2 as const, name: 'Release watcher', instructions: 'Check upstream releases against the current integration.' }

it('confirms the saved agent in place, preserves edits on cancel and returns to the list after archive', async () => {
  const { api, chatDraft, scheduleRow } = mount()
  await chatDraft(PLAN)
  await scheduleRow('09:00')
  await chatDraft(REVIEWER)
  await click(PLAN.name)
  expect(screen.queryByText(/Forget/)).toBeNull()
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Unsaved name' } })
  await click('Archive')
  const dialog = within(await screen.findByRole('dialog', { name: 'Archive Release watcher?' }))
  expect(dialog.getByText(/delete any schedule.*Unsaved changes/)).toBeInTheDocument()
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
  expect(api.archive).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Name')).toHaveValue('Unsaved name')
  await click('Archive')
  await click('Archive agent')
  await screen.findByText(REVIEWER.name)
  expect(api.archive).toHaveBeenCalledExactlyOnceWith({ id: 'a', revision: 1 })
  expect(api.save).not.toHaveBeenCalled()
  expect(screen.queryByText(PLAN.name)).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps the draft open if archive fails', async () => {
  const { api, chatDraft } = mount()
  await chatDraft(PLAN)
  vi.mocked(api.archive).mockRejectedValueOnce(new Error('This agent changed. Reopen it before continuing.'))
  await click(PLAN.name)
  await click('Archive')
  await click('Archive agent')
  expect(await screen.findByRole('alert')).toHaveTextContent(/agent changed/)
  await click('Cancel')
  expect(screen.getByLabelText('Name')).toHaveValue(PLAN.name)
  await click('Archive')
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => api.archive({ id: 'a', revision: 1 }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByLabelText('Name')).toBeNull()
})

const CONFIG = { folder: '/fixture/project', provider: 'codex' as const, model: 'fixture-model', time: '09:30' }

function localExecution() {
  const state: ManagedState = {
    binding: null, models: [{ provider: CONFIG.provider, id: CONFIG.model, label: 'Fixture Model', efforts: ['medium', 'high'] }],
    nextAt: null, timeZone: 'America/New_York', runId: null, busy: false, canRun: false,
    status: null, history: [], lastAttempt: null, lastAt: null, error: null,
  }
  const managed: ManagedBridge = {
    conversation: vi.fn(),
    answer: vi.fn(),
    state: vi.fn(async () => ({ ...state })),
    chooseFolder: vi.fn(async () => CONFIG.folder),
    reviewFolder: vi.fn(),
    configure: vi.fn(async () => {}),
    schedule: vi.fn(async () => {}),
    runNow: vi.fn(async () => {}),
    resetSession: vi.fn(async () => {}),
  }
  return { state, managed, ...mount(managed) }
}

it('keeps local execution actions and pickers at the schedule field size', async () => {
  const { state, chatDraft } = localExecution()
  state.binding = { ...CONFIG, token: 'scheduled', revision: 1, approved: true, enabled: true }
  state.runId = 'active'
  await chatDraft(PLAN)
  await click(PLAN.name)
  const panel = within(await screen.findByRole('region', { name: 'Local execution' }))
  const field = await panel.findByLabelText('Schedule time')
  const size = field.closest('[data-size]')?.getAttribute('data-size')
  expect(size).toBe('sm')
  for (const button of panel.getAllByRole('button')) expect(button).toHaveAttribute('data-size', size)
})

it('approves a saved revision, enables and pauses explicitly, and opens the real session', async () => {
  const { state, managed, chatDraft, refresh, openRun } = localExecution()
  await chatDraft(PLAN)
  await click(PLAN.name)
  await screen.findByRole('region', { name: 'Local execution' })
  expect(await screen.findByRole('button', { name: 'Approve revision 1' })).toBeDisabled()
  await click('Choose project folder')
  fireEvent.click(await screen.findByRole('button', { name: /Provider and model:/ }))
  fireEvent.click(await screen.findByRole('option', { name: /Fixture Model/ }))
  fireEvent.change(screen.getByLabelText('Schedule time'), { target: { value: CONFIG.time } })
  await click('Approve revision 1')
  await waitFor(() => expect(managed.configure).toHaveBeenCalledWith({ id: 'a', revision: 1 }, null, { ...CONFIG, effort: null, cadence: 'daily' }))
  expect(managed.runNow).not.toHaveBeenCalled()
  expect(managed.schedule).not.toHaveBeenCalled()
  state.binding = { ...CONFIG, token: 'approved', revision: 1, approved: true, enabled: false }
  state.canRun = true
  await refresh()
  await click('Enable schedule')
  expect(managed.schedule).toHaveBeenCalledWith({ id: 'a', revision: 1 }, 'approved', true)
  state.binding = { ...state.binding, token: 'scheduled', enabled: true }
  state.nextAt = Date.parse('2026-12-19T14:30:00Z')
  await refresh()
  await screen.findByText(/Next run/)
  await click('Run now')
  expect(managed.runNow).toHaveBeenCalledWith({ id: 'a', revision: 1 }, 'scheduled')
  state.runId = 'real-run'
  state.busy = true
  state.canRun = false
  state.status = 'Working'
  await refresh()
  expect(screen.getByRole('button', { name: 'Run now' })).toBeDisabled()
  await click('Open session')
  expect(openRun).toHaveBeenCalledWith('real-run')
  await click('Pause schedule')
  expect(managed.schedule).toHaveBeenCalledWith({ id: 'a', revision: 1 }, 'scheduled', false)
})

it('blocks unsaved and stale revisions and keeps imported v2 plans in reference mode', async () => {
  const { state, managed, chatDraft, refresh } = localExecution()
  await chatDraft(PLAN)
  await click(PLAN.name)
  state.binding = { ...CONFIG, token: 'approved', revision: 1, approved: true, enabled: true }
  state.canRun = true
  await refresh()
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Working copy.' } })
  expect(screen.getByRole('button', { name: 'Run now' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Pause schedule' })).toBeEnabled()
  expect(managed.runNow).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: PLAN.instructions } })
  state.binding = { ...state.binding, approved: false, enabled: false }
  state.canRun = false
  state.error = 'Review and approve the saved revision.'
  await refresh()
  expect(screen.getByRole('button', { name: 'Run now' })).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent(state.error)
  await click('Close')
  await chatDraft({ ...PLAN, name: 'Imported watcher' }, true)
  await click('Imported watcher')
  expect(screen.getByText('Revision 1 · Imported reference')).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Local execution' })).not.toBeInTheDocument()
})

it('shows active and paused schedule summaries from the list without reading each editor state', async () => {
  const { api, managed, chatDraft, scheduleRow, refresh } = localExecution()
  await chatDraft(PLAN)
  const row = screen.getByRole('button', { name: /Release watcher/ })
  expect(row).toHaveTextContent('Local draft · r1')
  await scheduleRow('09:30')
  expect(row).toHaveTextContent('Daily at 09:30 · r1')
  await scheduleRow(null)
  expect(row).toHaveTextContent('Schedule paused · r1')
  const reads = vi.mocked(api.list).mock.calls.length
  await refresh()
  expect(api.list).toHaveBeenCalledTimes(reads)
  expect(managed.state).not.toHaveBeenCalled()
})

it('edits selected days and opens the session from an older attempt', async () => {
  const { state, managed, chatDraft, openRun } = localExecution()
  state.binding = { ...CONFIG, token: 'scheduled', revision: 1, approved: true, enabled: true }
  state.history = [{
    id: 'history', at: Date.parse('2026-12-19T14:30:00Z'), trigger: 'scheduled',
    outcome: 'completed', runId: 'old-parent', sessionLink: null,
  }]
  await chatDraft(PLAN)
  await click(PLAN.name)
  fireEvent.click(await screen.findByRole('button', { name: /Repeat:/ }))
  fireEvent.click(await screen.findByRole('option', { name: 'Specific days' }))
  const days = within(screen.getByRole('group', { name: 'Schedule days' }))
  const approve = screen.getByRole('button', { name: 'Approve revision 1' })
  expect(approve).toBeDisabled()
  fireEvent.click(days.getByRole('button', { name: 'Sat' }))
  fireEvent.click(days.getByRole('button', { name: 'Mon' }))
  expect(days.getByRole('button', { name: 'Mon' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(approve)
  await waitFor(() => expect(managed.configure).toHaveBeenCalledWith(
    { id: 'a', revision: 1 }, 'scheduled', { ...CONFIG, effort: null, cadence: 'custom', days: [1, 6] },
  ))
  const history = within(screen.getByRole('region', { name: 'Recent runs' }))
  expect(history.getByText('Scheduled · Parent turn completed')).toBeVisible()
  fireEvent.click(history.getByRole('button', { name: /Open session for scheduled run/ }))
  expect(openRun).toHaveBeenCalledWith('old-parent')
})

it('saves the selected effort and resets the choice when switching to a model without effort', async () => {
  const { state, managed, chatDraft, refresh } = localExecution()
  state.binding = { ...CONFIG, token: 'saved', revision: 1, approved: true, enabled: false }
  state.models.push({ provider: 'codex', id: 'without-effort', label: 'Without effort', efforts: [] })
  await chatDraft(PLAN)
  await click(PLAN.name)
  fireEvent.click(await screen.findByRole('button', { name: 'Reasoning effort: Provider default' }))
  expect(screen.queryByRole('option', { name: 'Low' })).toBeNull()
  fireEvent.click(await screen.findByRole('option', { name: 'High' }))
  await click('Approve revision 1')
  await waitFor(() => expect(managed.configure).toHaveBeenCalledWith(
    { id: 'a', revision: 1 }, 'saved', { ...CONFIG, effort: 'high', cadence: 'daily' },
  ))

  state.binding = { ...state.binding, token: 'updated', effort: 'high' }
  await refresh()
  expect(await screen.findByRole('button', { name: 'Reasoning effort: High' })).toBeVisible()
  fireEvent.click(await screen.findByRole('button', { name: /Provider and model: .*Fixture Model/ }))
  fireEvent.click(await screen.findByRole('option', { name: /Without effort/ }))
  expect(screen.queryByRole('button', { name: /Reasoning effort/ })).toBeNull()
  await click('Approve revision 1')
  await waitFor(() => expect(managed.configure).toHaveBeenLastCalledWith(
    { id: 'a', revision: 1 }, 'updated', { ...CONFIG, model: 'without-effort', effort: null, cadence: 'daily' },
  ))
})

it('shows the saved legacy handoff when recent runs are empty', async () => {
  const { state, chatDraft } = localExecution()
  state.binding = { ...CONFIG, token: 'approved', revision: 1, approved: true, enabled: false }
  state.lastAt = Date.parse('2026-12-19T14:30:00Z')
  state.lastAttempt = 'sent'
  await chatDraft(PLAN)
  await click(PLAN.name)
  const last = within(await screen.findByRole('region', { name: 'Last attempt' }))
  expect(last.getByText(/Sent to session/)).toBeVisible()
  expect(last.queryByText(/completed|manual|scheduled/i)).toBeNull()
})
