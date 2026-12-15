import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../../../src/renderer/App'
import { createFixtureBridge, sampleSeed } from '../../../src/renderer/fixtures/orbit.fixture'
import type { IssueMatch, Read } from '../../../src/shared/linear'
import { deferred } from '../../deferred'
import { outsideRow } from '../helpers'

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))

const now = Date.parse('2026-12-14T12:00:00Z')
const loose = { id: crypto.randomUUID(), key: 'OPS-10', title: 'Publish notes', projectId: null }
const field = () => screen.getByRole('combobox', { name: 'Linear issue' })
const dialog = () => within(screen.getByRole('dialog'))
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)) })
const press = (key: string) => fireEvent.keyDown(field(), { key })
const settle = () => act(async () => vi.advanceTimersByTimeAsync(350))
const type = (value: string) => fireEvent.change(field(), { target: { value } })
const linearTab = () => act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Linear' })) })

async function setup(title = 'Compare ENG-10 and ENG-12') {
  vi.useFakeTimers({ now })
  const linear = sampleSeed(now).linear!
  linear.projectless = [loose]
  const { scope, projects } = linear.catalog
  const row = outsideRow({ id: 'root', title, provider: 'codex', firstMessage: 'Private prompt' })
  const bridge = createFixtureBridge({
    linear, outside: [row], settings: {
      'agent.preferred': 'claude', 'ui.selected': 'board',
      [`linear.${scope.workspaceId}.${scope.userId}.project`]: projects[0].id,
    },
  })
  const lookup = vi.spyOn(bridge.linear, 'lookup')
  const links = vi.spyOn(bridge.linear, 'links')
  const save = vi.spyOn(bridge.linear, 'saveLinks')
  render(<App bridge={bridge} />)
  await act(async () => {})
  return { bridge, scope, row, lookup, links, save, issues: linear.issues }
}

afterEach(() => vi.useRealTimers())

describe('Linear link editor', () => {
  it('offers no link button for a child whose parent left the board', async () => {
    const { bridge } = await setup()
    await act(async () => bridge.addOutside(outsideRow({ id: 'child', title: 'ENG-10 child', hasParent: true })))
    const child = within(screen.getByRole('listitem', { name: 'ENG-10 child' }))
    expect(child.queryByRole('button', { name: /Link to Linear issue/ })).toBeNull()
  })

  it('returns focus to the same Home card when its column changes while editing', async () => {
    const { bridge, row } = await setup()
    const trigger = button(/Link to Linear issue for Compare/)
    await click(/Link to Linear issue for Compare/)
    await act(async () => { await bridge.outside.setDone(row.id, true) })
    await settle()
    expect(trigger.isConnected).toBe(false)
    press('Escape')
    await settle()
    expect(button(/Link to Linear issue for Compare/)).toHaveFocus()
  })

  it('includes the original run when unlinking a launch from its native Home card', async () => {
    const { bridge, scope, issues, save } = await setup()
    const runId = crypto.randomUUID()
    const linear = { ...scope, runId, issueId: issues[0].id, startedAt: now }
    await act(async () => bridge.addOutside(outsideRow({ id: 'native', title: 'Launch', linear })))
    await click(/Link to Linear issue for Launch/)
    expect(dialog().getByText('Selected at launch')).toBeVisible()
    await click('Unlink')
    await click('Save')
    expect(save).toHaveBeenCalledExactlyOnceWith(scope, [{
      cardKey: 'claude:native', expectedRevision: 0, expectedLaunchRunId: runId, source: 'manual', primary: null, related: [],
    }])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('links from Home with suggested keys, stages roles and saves one edit without dragging or opening a session', async () => {
    const { bridge, row, scope, lookup, links, save, issues } = await setup()
    const trigger = button(/Link to Linear issue for Compare/)
    const setData = vi.fn()
    expect(fireEvent.mouseDown(trigger)).toBe(false)
    expect(fireEvent.dragStart(trigger, { dataTransfer: { setData } })).toBe(false)
    expect(setData).not.toHaveBeenCalled()
    expect(links).not.toHaveBeenCalled()
    await click(/Link to Linear issue for Compare/)
    expect(links).toHaveBeenCalledOnce()
    expect(field()).toHaveFocus()
    expect(lookup).not.toHaveBeenCalled()
    expect(dialog().getByRole('option', { name: /ENG-10.*From session title/ })).toBeVisible()
    press('Enter')
    await settle()
    expect(dialog().getByText('Migrate endpoints')).toBeVisible()
    type('eng-12')
    await settle()
    press('Enter')
    expect(lookup.mock.calls).toEqual([[scope, 'ENG-10'], [scope, 'ENG-12']])
    expect(save).not.toHaveBeenCalled()
    await click('Make ENG-12 primary')
    await click('Save')
    const formerPrimary = issues.find(issue => issue.key === 'ENG-10')!.id
    const newPrimary = issues.find(issue => issue.key === 'ENG-12')!.id
    expect(save).toHaveBeenCalledExactlyOnceWith(scope, [{
      cardKey: row.cardKey, primary: newPrimary, related: [formerPrimary], source: 'manual', expectedRevision: 0,
    }])
    await settle()
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAccessibleName(/Manage Linear links/)
    await click(/Manage Linear links/)
    await click('Remove ENG-10')
    await click('Cancel')
    expect(save).toHaveBeenCalledOnce()
    expect(await bridge.linear.links(scope)).toMatchObject({ value: { book: { entries: { [row.cardKey]: { related: [formerPrimary] } } } } })
  })

  it('ignores stale responses, arbitrary text and foreign URLs, and shows a projectless primary on Home', async () => {
    const { scope, lookup, save } = await setup('Unassigned work')
    await click(/Link to Linear issue/)
    type('private text and ENG-11')
    await settle()
    type('https://linear.app/elsewhere/issue/ENG-10')
    await settle()
    expect(lookup).not.toHaveBeenCalled()
    const first = deferred<Read<IssueMatch[]>>()
    lookup.mockReturnValueOnce(first.promise)
    type('ENG-10')
    await settle()
    type('https://linear.app/example/issue/ops-10/private-title?foo=bar')
    await settle()
    expect(lookup.mock.calls).toEqual([[scope, 'ENG-10'], [scope, 'OPS-10']])
    const staleTitle = 'Old selection'
    await act(async () => first.resolve({ kind: 'ok', value: [{ ...loose, key: 'ENG-10', title: staleTitle }] }))
    expect(screen.queryByText(new RegExp(staleTitle))).toBeNull()
    expect(dialog().getByRole('option', { name: /OPS-10.*Publish notes/ })).toBeVisible()
    press('Enter')
    type('OPS-10')
    await settle()
    expect(dialog().queryByRole('option')).toBeNull()
    await click('Save')
    expect(save.mock.calls[0][1][0]).toMatchObject({ primary: loose.id, related: [] })
    expect(screen.getByRole('listitem', { name: 'Unassigned work' })).toHaveTextContent(/OPS-10.*No project/)
  })

  it('offers keyboard selection across teams, retry on failure and Escape to discard the draft', async () => {
    const { links, lookup, save } = await setup('Prepare notes')
    links.mockResolvedValueOnce({ kind: 'transient', message: 'Cannot load links' })
    await click(/Link to Linear issue/)
    expect(dialog().getByRole('alert')).toHaveTextContent('Cannot load links')
    await click('Retry')
    lookup.mockResolvedValueOnce({ kind: 'transient', message: 'Lookup failed' })
    type('#10')
    await settle()
    expect(dialog().getByRole('alert')).toHaveTextContent('Lookup failed')
    await click('Retry')
    await settle()
    press('ArrowDown')
    expect(field()).toHaveAttribute('aria-activedescendant', dialog().getByRole('option', { name: /OPS-10/ }).id)
    press('Enter')
    expect(dialog().getByText(loose.title)).toBeVisible()
    press('Escape')
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(button(/Link to Linear issue/)).toHaveFocus()
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps a Home badge out of another card’s suggestions while rechecking access', async () => {
    const { bridge, scope, lookup, save, issues } = await setup('First card')
    await click(/Link to Linear issue for First card/)
    type(loose.key)
    press('Enter')
    await settle()
    await click('Save')
    const first = screen.getByRole('listitem', { name: 'First card' })
    expect(first).toHaveTextContent('OPS-10 · No project')
    await act(async () => bridge.addOutside(outsideRow({ id: 'second', title: 'OPS-10 suggestion' })))
    const pending = deferred<Read<IssueMatch[]>>()
    const resolve = vi.spyOn(bridge.linear, 'resolve').mockReturnValueOnce(pending.promise)
    lookup.mockClear().mockResolvedValueOnce({ kind: 'ok', value: [] })
    await click(/Link to Linear issue for OPS-10 suggestion/)
    expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, [loose.id])
    expect(first).toHaveTextContent('OPS-10 · No project')
    expect(dialog().getByRole('option', { name: /OPS-10/ })).not.toHaveTextContent(loose.title)
    press('Enter')
    await settle()
    expect(lookup).toHaveBeenCalledExactlyOnceWith(scope, loose.key)
    await act(async () => pending.resolve({ kind: 'ok', value: [] }))
    expect(first).not.toHaveTextContent('OPS-10 · No project')
    expect(dialog().queryByText(loose.title)).toBeNull()
    expect(button('Save')).toBeDisabled()
    type('ENG-10')
    press('Enter')
    await settle()
    await click('Save')
    expect(save.mock.calls.at(-1)![1][0]).toMatchObject({ primary: issues.find(i => i.key === 'ENG-10')!.id, related: [] })
    expect(first).not.toHaveTextContent('OPS-10 · No project')
  })

  it('explains a match in Linear, manages references, keeps an unavailable issue and saves an explicit unlink', async () => {
    const { bridge, save, issues, row } = await setup('ENG-10 migration')
    await linearTab()
    await click('Expand ENG-8')
    await click(/Manage Linear links/)
    expect(dialog().getByText('From session title')).toBeVisible()
    type('ENG-12')
    await settle()
    press('Enter')
    await click('Save')
    const reference = button(/Open related session/).closest('li')!
    await act(async () => { fireEvent.click(within(reference).getByRole('button', { name: /Manage Linear links/ })) })
    await click('Make ENG-12 primary')
    await click('Save')
    expect(save.mock.calls.at(-1)![1][0]).toMatchObject({
      primary: issues.find(i => i.key === 'ENG-12')!.id, related: [issues.find(i => i.key === 'ENG-10')!.id], expectedRevision: 2,
    })
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Home' })) })
    vi.spyOn(bridge.linear, 'resolve').mockResolvedValueOnce({ kind: 'ok', value: issues.filter(i => i.key === 'ENG-10') })
    await click(/Manage Linear links/)
    expect(dialog().getByText('Issue unavailable')).toBeVisible()
    type('ENG-20')
    await settle()
    press('Enter')
    await click('Save')
    expect(save.mock.calls.at(-1)![1][0]).toMatchObject({
      primary: issues.find(i => i.key === 'ENG-12')!.id,
      related: [issues.find(i => i.key === 'ENG-10')!.id, issues.find(i => i.key === 'ENG-20')!.id],
    })
    await click(/Manage Linear links/)
    await click('Unlink')
    expect(dialog().queryByRole('option')).toBeNull()
    await click('Save')
    const unlinkEdit = save.mock.calls.at(-1)![1][0]
    expect(unlinkEdit).toMatchObject({ cardKey: row.cardKey, primary: null, related: [], expectedRevision: 4 })
    await click(/Link to Linear issue/)
    expect(dialog().queryByRole('option')).toBeNull()
    await click('Cancel')
    await linearTab()
    expect(save).toHaveBeenCalledTimes(5)
  })

  it('discards a Home draft and its issue details on access loss before a different account is verified', async () => {
    const { links, lookup, save, scope } = await setup('Private work')
    await click(/Link to Linear issue/)
    type('OPS-10')
    press('Enter')
    await settle()
    expect(dialog().getByText(loose.title)).toBeVisible()
    lookup.mockResolvedValueOnce({ kind: 'denied', message: 'Account changed' })
    type('ENG-10')
    await settle()
    expect(dialog().getByRole('alert')).toHaveTextContent('Account changed')
    expect(screen.queryByText(loose.title)).toBeNull()
    links.mockResolvedValueOnce({ kind: 'ok', value: {
      scope: { ...scope, userId: crypto.randomUUID() }, workspaceSlug: 'example', book: { entries: {}, blocked: [] },
    } })
    await click('Retry')
    expect(field()).toHaveValue('')
    expect(button('Save')).toBeDisabled()
    expect(save).not.toHaveBeenCalled()
  })

  it('ignores a pending selection after clearing the draft and keeps a failed save editable', async () => {
    const { lookup, save, issues } = await setup('Review')
    await click(/Link to Linear issue/)
    type('ENG-10')
    press('Enter')
    await settle()
    const pending = deferred<Read<IssueMatch[]>>()
    lookup.mockReturnValueOnce(pending.promise)
    type('OPS-10')
    press('Enter')
    await settle()
    await click('Clear')
    await act(async () => pending.resolve({ kind: 'ok', value: [loose] }))
    expect(button('Save')).toBeDisabled()
    type('ENG-10')
    press('Enter')
    save.mockResolvedValueOnce({ kind: 'transient', message: 'Could not save links' })
    await click('Save')
    expect(dialog().getByRole('alert')).toHaveTextContent('Could not save links')
    await click('Retry')
    await click('Save')
    expect(save.mock.calls.at(-1)![1][0]).toMatchObject({
      primary: issues.find(i => i.key === 'ENG-10')!.id, related: [], expectedRevision: 0,
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
