import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ManagedAgents } from '../../src/renderer/agents/ManagedAgents'
import { REVIEWER, type PortableBridge, type AgentDraft } from '../../src/shared/portableAgents'
import type { ChangeEvent } from '../../src/shared/types'

function mount() {
  let change!: (event: ChangeEvent) => void
  const drafts: AgentDraft[] = []
  const api: PortableBridge = {
    list: async () => ({ drafts: [...drafts], problems: [], model: 'test-model' }),
    save: vi.fn(),
    history: vi.fn(),
    remove: vi.fn(),
    openHost: vi.fn(),
    importFile: vi.fn(async () => REVIEWER),
    exportFile: vi.fn(async () => true),
    generate: vi.fn(async () => REVIEWER),
    preview: vi.fn(async () => [
      { actual: 'flag', reason: 'Regression' },
      { actual: 'flag', reason: 'Unexpected' },
    ]),
  }
  render(
    <ManagedAgents
      api={api}
      onChange={(cb) => {
        change = cb
        return () => {}
      }}
    />,
  )
  return {
    api,
    async chatDraft() {
      drafts.push({ id: 'a', revision: 1, definition: REVIEWER, updatedAt: '2026-12-17T00:00:00Z' })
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

it('keeps diff lines separate when editing a generated example', async () => {
  const { api } = mount()
  await click('New agent')
  await click('Use example')
  const diff = '@@ login @@\n-validateExpiry()\n+return session'
  fireEvent.change(screen.getByLabelText('Example 1'), { target: { value: diff } })
  await click('Save draft')
  await waitFor(() => expect(api.save).toHaveBeenCalledWith(
    expect.objectContaining({ examples: [{ input: diff, expect: 'flag' }, REVIEWER.examples[1]] }),
    undefined,
  ))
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
