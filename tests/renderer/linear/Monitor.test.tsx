import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../../../src/renderer/App'
import { createFixtureBridge, sampleSeed } from '../../../src/renderer/fixtures/orbit.fixture'
import { outsideRow, todo } from '../helpers'

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))

const now = Date.parse('2026-12-14T12:00:00Z')
const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString()
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
const scroller = () => screen.getByRole('region', { name: 'Project issues' })
const project = () => screen.getByRole('combobox', { name: 'Project' })
const related = /Open related session Migrate handlers/

async function setup() {
  vi.useFakeTimers({ now })
  const linear = sampleSeed(now).linear!
  const { scope } = linear.catalog
  const parent = linear.issues.find(row => row.key === 'ENG-8')!
  Object.assign(parent, { status: 'Done', statusType: 'completed' })
  const issueId = linear.issues.find(row => row.key === 'ENG-10')!.id
  const sibling = linear.issues.find(row => row.key === 'ENG-12')!
  const other = { id: crypto.randomUUID(), key: 'P-OPS-2', name: 'Delivery', mine: true }
  const remote = { ...sibling, id: crypto.randomUUID(), projectId: other.id, key: 'OPS-2', title: 'Rollout notes', parent: 'OPS-1' }
  linear.catalog.projects.push(other)
  linear.issues.push({ ...remote, id: crypto.randomUUID(), key: 'OPS-1', title: 'Launch', parent: null }, remote)
  const link = { ...scope, issueId, startedAt: now - 600_000 }
  const worker = outsideRow({
    id: 'worker', title: 'Migrate handlers', provider: 'codex', linear: link, folder: '~/work/section',
    git: { branch: 'eng-10-handlers', head: '1234567', base: 'main', changed: 2, ahead: 0, state: 'uncommitted', gone: false },
    lastTurn: 'in_progress', processRunning: true,
    step: { text: 'Running integration tests', tool: null, startedAt: ago(252) },
  })
  const bridge = createFixtureBridge({
    linear,
    settings: {
      'agent.preferred': 'claude', 'ui.selected': 'linear',
      [`linear.${scope.workspaceId}.${scope.userId}.project`]: parent.projectId,
    },
    todos: [todo({
      id: 'check', kind: 'check', text: 'Confirm the API response',
      source: { provider: 'codex', nativeRef: 'worker', title: worker.title!, runId: null, opens: true },
    })],
  })
  render(<App bridge={bridge} />)
  await act(async () => {})
  fireEvent.blur(window)
  async function relate() {
    await act(async () => {
      const saved = await bridge.linear.saveLinks(scope, [{
        cardKey: worker.cardKey, primary: issueId, related: [sibling.id, remote.id], source: 'manual', expectedRevision: 0,
      }])
      expect(saved.kind).toBe('ok')
    })
  }
  return { bridge, worker, link, relate, linear, other }
}

afterEach(() => { vi.useRealTimers() })

describe('Monitor Linear sessions', () => {
  it('counts the direct project card and opens its waiting grandchild from either project', async () => {
    const { bridge, worker, link, linear, other } = await setup()
    const owner = linear.catalog.projects.find(project => project.id !== other.id)!
    const remote = linear.issues.find(issue => issue.key === 'OPS-2')!
    const section = () => screen.getByRole('region', { name: 'Project sessions' })
    const totals = () => screen.getByText(/\d+ working · \d+ needs you · \d+ of \d+ issues done/)
    expect(section()).toBeVisible()
    await act(async () => {
      bridge.addOutside({ ...worker, linear: undefined })
      const saved = await bridge.linear.saveLinks(linear.catalog.scope, [{
        cardKey: worker.cardKey, primary: null, directProjectId: owner.id, related: [remote.id], source: 'manual', expectedRevision: 0,
      }])
      expect(saved.kind).toBe('ok')
    })
    expect(within(section()).getByRole('listitem', { name: 'Migrate handlers' })).toBeVisible()
    expect(totals()).toHaveTextContent('1 working · 0 needs you · 2 of 5 issues done')
    expect(button('Expand ENG-8')).toHaveAttribute('aria-expanded', 'false')

    const child = outsideRow({ id: 'child', title: 'Verify output', parentId: worker.id, lastActivityAt: ago(31 * 86_400) })
    const grandchild = outsideRow({ id: 'approval', title: 'Approve migration', parentId: child.id, needsYou: true, waitingReason: 'approval' })
    const projectWorker = outsideRow({ id: 'project-work', title: 'Build release', linear: {
      ...linear.catalog.scope, directProjectId: owner.id, startedAt: link.startedAt - 1,
    }, lastTurn: 'in_progress', processRunning: true })
    await act(async () => {
      bridge.addOutside(child)
      bridge.addOutside(grandchild)
      bridge.addOutside(projectWorker)
    })
    expect(totals()).toHaveTextContent('1 working · 1 needs you · 2 of 5 issues done')
    expect(within(section()).getAllByRole('listitem').slice(0, 2).map(card => card.getAttribute('aria-label')))
      .toEqual(['Migrate handlers', 'Build release'])
    expect(button('Expand ENG-8')).toHaveAttribute('aria-expanded', 'false')

    const visit = async (open: string | RegExp, name: string) => {
      fireEvent.scroll(scroller(), { target: { scrollTop: 65 } })
      await act(async () => { click(open) })
      expect(screen.getByRole('tab', { name: /Approve migration/ })).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByRole('tab', { name: /Verify output/ })).toBeVisible()
      await act(async () => { click('Linear') })
      expect(project()).toHaveValue(name)
      expect(scroller().scrollTop).toBe(65)
    }
    await visit('Open Approve migration', owner.name)
    click('Project sessions')
    expect(button('Project sessions')).toHaveAttribute('aria-expanded', 'false')
    expect(totals()).toHaveTextContent('1 working · 1 needs you · 2 of 5 issues done')
    await act(async () => bridge.addOutside(outsideRow({ id: 'issue-worker', title: 'Validate updates', linear: link,
      lastTurn: 'in_progress', processRunning: true })))
    expect(totals()).toHaveTextContent('2 working · 1 needs you · 2 of 5 issues done')
    expect(button('Collapse ENG-8')).toHaveAttribute('aria-expanded', 'true')

    act(() => project().focus())
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: other.name })) })
    expect(totals()).toHaveTextContent('0 working · 0 needs you · 0 of 2 issues done')
    expect(button('Expand OPS-1')).toHaveAttribute('aria-expanded', 'false')
    search('OPS-2')
    expect(button(related)).toHaveTextContent(owner.key)
    expect(button(related)).toHaveTextContent('Needs you')
    await visit(related, other.name)
    vi.spyOn(bridge.linear, 'catalog').mockImplementationOnce(async () => ({
      kind: 'ok', value: { ...linear.catalog, projects: [other] },
    }))
    await act(async () => { click('Refresh') })
    expect(button(related)).toHaveTextContent(/Primary unavailable.*Needs you/)
    expect(scroller()).not.toHaveTextContent(owner.key)
  })

  it('restores open project history and keeps idle project cards in launch order', async () => {
    const { bridge, link, linear, other } = await setup()
    const owner = linear.catalog.projects.find(project => project.id !== other.id)!
    const direct = { ...linear.catalog.scope, directProjectId: owner.id, startedAt: link.startedAt }
    const old = ago(31 * 86_400)
    const history = outsideRow({ id: 'old', title: 'Map project dependencies', lastActivityAt: old,
      linear: { ...direct, startedAt: Date.parse(old) } })
    await act(async () => {
      bridge.addOutside(outsideRow({ id: 'new-idle', title: 'Review project budget', linear: direct }))
      bridge.addOutside(outsideRow({ id: 'older-idle', title: 'Review project design', linear: { ...direct, startedAt: direct.startedAt - 1 } }))
      bridge.addOutside(history)
    })
    const section = () => within(screen.getByRole('region', { name: 'Project sessions' }))
    const cards = () => section().getAllByRole('listitem').map(card => card.getAttribute('aria-label')).filter(Boolean)
    expect(cards()).toEqual(['Review project design', 'Review project budget'])
    expect(button('Earlier sessions (1)')).toHaveAttribute('aria-expanded', 'false')
    click('Earlier sessions (1)')
    fireEvent.scroll(scroller(), { target: { scrollTop: 72 } })
    await act(async () => { click('Open Map project dependencies') })
    await act(async () => { click('Linear') })
    expect(button('Earlier sessions (1)')).toHaveAttribute('aria-expanded', 'true')
    expect(button('Open Map project dependencies')).toBeVisible()
    expect(scroller().scrollTop).toBe(72)
    await act(async () => {
      await bridge.outside.dismiss(history.id)
      bridge.addOutside({ ...history, lastActivityAt: ago(0), recordActivityAt: ago(0) })
    })
    expect(cards()).toEqual(['Map project dependencies', 'Review project design', 'Review project budget'])
    expect(screen.queryByRole('button', { name: /Earlier sessions/ })).toBeNull()
  })

  it('opens both references on the waiting grandchild, preserving aged ancestors, filters and scroll', async () => {
    const { bridge, worker, relate } = await setup()
    await act(async () => bridge.addOutside(worker))
    await relate()
    expect(button(related)).toHaveTextContent(/Migrate handlers.*ENG-10.*Working/)
    expect(screen.getByText(/1 working · 0 needs you/)).toBeVisible()
    const toggleFilter = (name: string) => act(async () => { fireEvent.click(screen.getByRole('checkbox', { name })) })
    await toggleFilter('My projects')
    await toggleFilter('Working sessions')
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(screen.getByRole('option', { name: 'Reporting infrastructure' })).toBeVisible()

    const child = outsideRow({ id: 'child', title: 'Verify output', parentId: worker.id, lastActivityAt: ago(31 * 86_400) })
    const grandchild = outsideRow({ id: 'approval', title: 'Approve migration', parentId: child.id, needsYou: true, waitingReason: 'approval' })
    await act(async () => {
      bridge.addOutside(child)
      bridge.addOutside(grandchild)
    })
    expect(screen.queryByRole('option')).toBeNull()
    await toggleFilter('Working sessions')
    fireEvent.keyDown(project(), { key: 'Escape' })
    expect(screen.getByText(/0 working · 1 needs you/)).toBeVisible()
    expect(button('Open Approve migration')).toBeVisible()
    const visit = async (name: string) => {
      expect(button(related)).toHaveTextContent(/Migrate handlers.*ENG-10.*Needs you/)
      fireEvent.scroll(scroller(), { target: { scrollTop: 65 } })
      await act(async () => { click(related) })
      expect(screen.getByRole('tab', { name: /Approve migration/ })).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByRole('tab', { name: /Verify output/ })).toBeVisible()
      expect(screen.getByRole('tab', { name: /Migrate handlers/ })).toBeVisible()
      await act(async () => { click('Linear') })
      expect(project()).toHaveValue(name)
      expect(scroller().scrollTop).toBe(65)
    }
    await visit('Reporting infrastructure')
    act(() => project().focus())
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Delivery' })) })
    expect(screen.getByText(/0 working · 0 needs you/)).toBeVisible()
    expect(button('Expand OPS-1')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: related })).toBeNull()
    search('OPS-2')
    await visit('Delivery')
    expect(screen.getByRole('searchbox')).toHaveValue('OPS-2')
    search('')
    expect(screen.queryByRole('button', { name: related })).toBeNull()
  })

  it('folds older references into history and restores them as idle or working alongside their primary', async () => {
    const { bridge, worker, relate } = await setup()
    const idle = { ...worker, lastTurn: 'completed' as const, processRunning: false }
    await act(async () => bridge.addOutside({ ...idle, lastActivityAt: ago(31 * 86_400), recordActivityAt: ago(31 * 86_400) }))
    await relate()
    click('Expand ENG-8')
    expect(screen.queryByRole('button', { name: related })).toBeNull()
    const sibling = within(screen.getByText('Update exports').closest('li')!)
    fireEvent.click(sibling.getByRole('button', { name: 'Earlier sessions (1)' }))
    expect(button(related)).toHaveTextContent(/ENG-10.*Earlier/)
    await act(async () => {
      await bridge.outside.dismiss(worker.id)
      bridge.addOutside(idle)
    })
    expect(button(related)).toHaveTextContent(/ENG-10.*Idle/)
    expect(screen.queryByText(/Earlier sessions/)).toBeNull()
    await act(async () => {
      await bridge.outside.dismiss(worker.id)
      bridge.addOutside(worker)
    })
    expect(button(related)).toHaveTextContent(/ENG-10.*Working/)
    expect(screen.getByText(/1 working · 0 needs you/)).toBeVisible()
  })

  it('reopens overflowing issue history before restoring scroll on return from a related thread', async () => {
    const { bridge, worker, link, linear, relate } = await setup()
    const sibling = linear.issues.find(row => row.key === 'ENG-12')!
    const old = ago(31 * 86_400)
    await act(async () => {
      for (let i = 0; i < 30; i++) bridge.addOutside(outsideRow({
        id: 'old-' + i, title: 'Earlier export ' + i, lastActivityAt: old, linear: { ...link, issueId: sibling.id },
      }))
      bridge.addOutside({ ...worker, lastActivityAt: old, recordActivityAt: old, lastTurn: 'completed', processRunning: false })
    })
    await relate()
    click('Expand ENG-8')
    click('Earlier sessions (31)')
    fireEvent.scroll(scroller(), { target: { scrollTop: 600 } })
    await act(async () => { click(related) })

    // jsdom has no layout. Clamp the returning scroller to the space its mounted history rows provide.
    const setTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!.set!
    const scroll = vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, top: number) {
      const limit = this.querySelectorAll('li li').length * 24
      setTop.call(this, this.getAttribute('aria-label') === 'Project issues' ? Math.min(limit, top) : top)
    })
    try {
      await act(async () => { click('Linear') })
    } finally {
      scroll.mockRestore()
    }
    expect(scroller().scrollTop).toBe(600)
    expect(button('Earlier sessions (31)')).toHaveAttribute('aria-expanded', 'true')
    expect(button('Earlier sessions (1)')).toHaveAttribute('aria-expanded', 'false')
    expect(button(related)).toBeVisible()
  })

  it('updates a moved primary key and hides it on lost access without counting the reference', async () => {
    const { bridge, worker, link, relate, linear, other } = await setup()
    await act(async () => bridge.addOutside(worker))
    await relate()
    expect(button(related)).toHaveTextContent('ENG-10')
    const remaining = linear.issues.filter(row => row.projectId !== other.id && row.id !== link.issueId)
    vi.spyOn(bridge.linear, 'issues').mockResolvedValue({ kind: 'ok', value: remaining })
    vi.spyOn(bridge.linear, 'resolve')
      .mockResolvedValueOnce({ kind: 'ok', value: [{ id: link.issueId, key: 'OPS-5', title: 'Renamed issue', projectId: other.id }] })
      .mockResolvedValueOnce({ kind: 'ok', value: [] })
    await act(async () => { click('Refresh') })
    expect(screen.getByText(/0 working · 0 needs you/)).toBeVisible()
    expect(button(related)).toHaveTextContent(/OPS-5.*Working/)
    const projects = vi.spyOn(bridge.linear, 'issueProjects')
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: 'Working sessions' })) })
    expect(screen.getByRole('option', { name: 'Delivery' })).toBeVisible()
    expect(projects).not.toHaveBeenCalled()
    fireEvent.keyDown(project(), { key: 'Escape' })
    await act(async () => { click('Refresh') })
    expect(button(related)).toHaveTextContent(/Primary unavailable.*Working/)
    expect(scroller()).not.toHaveTextContent(/ENG-10|OPS-5|Renamed issue/)
    expect(screen.getByText(/0 working · 0 needs you/)).toBeVisible()
  })

  it('a live step is readable without hover and one approval counts once, including in a folded completed parent', async () => {
    const { bridge, worker } = await setup()
    expect(screen.queryByText('Migrate endpoints')).toBeNull()
    await act(async () => bridge.addOutside(worker))
    const header = screen.getByText(/2 of 5 issues done/)
    expect(header).toHaveTextContent('1 working · 0 needs you')
    const card = screen.getByRole('listitem', { name: 'Migrate handlers' })
    expect(within(card).getByText('Codex')).toBeVisible()
    expect(within(card).getByText('Running integration tests')).toBeVisible()
    expect(card).toHaveTextContent('Working 4m 12s')
    expect(within(card).getByText('section')).toBeVisible()
    expect(within(card).getByText('eng-10-handlers')).toBeVisible()
    expect(within(card).getByText('2 uncommitted')).toBeVisible()
    expect(within(card).getByRole('button', { name: '1 check' })).toBeVisible()
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(card).toHaveTextContent('Working 4m 14s')

    click('Collapse ENG-8')
    const foldedParent = screen.getByText('Reporting pipeline').closest('li')!
    expect(foldedParent).toHaveTextContent('1 working')
    const child = outsideRow({ id: 'child', title: 'Check export', parentId: worker.id, needsYou: true, waitingReason: 'approval' })
    await act(async () => bridge.addOutside(child))
    expect(header).toHaveTextContent('0 working · 1 needs you')
    expect(foldedParent).toHaveTextContent('0 working · 1 needs you')
    expect(button('Expand ENG-8')).toHaveAttribute('aria-expanded', 'false')
    search('eng-10')
    expect(screen.getByText('Needs you')).toBeVisible()
    expect(screen.getByText(/Approval/)).toBeVisible()
    expect(screen.queryByText('Running integration tests')).toBeNull()
    expect(button('Open Check export')).toBeVisible()
    expect(button('1 side session')).toHaveAttribute('aria-expanded', 'false')
    search('rollout')
    expect(header).toHaveTextContent('1 needs you')
    search('')
    expect(button('Expand ENG-8')).toHaveAttribute('aria-expanded', 'false')
    click('Expand ENG-8')
    await act(async () => {
      await bridge.outside.setDone(child.id, true)
      await bridge.outside.setDone(worker.id, true)
    })
    expect(header).toHaveTextContent('0 working · 0 needs you · 2 of 5 issues done')
    expect(button(/Earlier sessions/)).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows the provider and last turn outcome on compact rows after an unsuccessful start', async () => {
    const { bridge, link } = await setup()
    await act(async () => {
      bridge.addOutside(outsideRow({ id: 'a', title: 'Review exports', provider: 'codex', linear: link, lastTurn: 'failed' }))
      bridge.addOutside(outsideRow({ id: 'b', title: 'Review data', provider: 'gemini', linear: link, lastTurn: 'interrupted' }))
    })
    click('Expand ENG-8')
    expect(screen.getByRole('listitem', { name: 'Review exports' })).toHaveTextContent(/Codex.*Failed/)
    expect(screen.getByRole('listitem', { name: 'Review data' })).toHaveTextContent(/Gemini.*Interrupted/)
    expect(screen.queryByText('Idle')).toBeNull()
  })

  it('keeps live and idle cards in launch order with independent, resumable history', async () => {
    const { bridge, worker, link } = await setup()
    const older = ago(31 * 86_400)
    const history = outsideRow({ id: 'history', title: 'Map dependencies', linear: { ...link, startedAt: Date.parse(older) }, lastActivityAt: older })
    const idle = outsideRow({ id: 'idle', title: 'Review endpoints', linear: { ...link, startedAt: link.startedAt - 1 } })
    await act(async () => {
      bridge.addOutside(worker)
      bridge.addOutside(idle)
      bridge.addOutside(history)
    })
    const names = () => within(scroller()).getAllByRole('button', { name: /^Open (?!ENG-)/ }).map(el => el.textContent)
    expect(names()).toEqual(['Review endpoints', 'Migrate handlers'])
    expect(screen.getByText('Idle')).toBeVisible()
    const all = screen.getByRole('checkbox', { name: 'Show all issues' })
    fireEvent.click(all)
    expect(button(/Earlier sessions/)).toHaveAttribute('aria-expanded', 'false')
    click(/Earlier sessions/)
    expect(button('Open Map dependencies')).toBeVisible()
    await act(async () => {
      await bridge.outside.dismiss(history.id)
      bridge.addOutside({ ...history, needsYou: true, waitingReason: 'question', recordActivityAt: ago(0), lastActivityAt: ago(0) })
    })
    expect(names()).toEqual(['Map dependencies', 'Review endpoints', 'Migrate handlers'])
    expect(screen.queryByText(/Earlier sessions/)).toBeNull()
    expect(screen.getByText(/1 working · 1 needs you/)).toBeVisible()
    fireEvent.click(all)
    await act(async () => {
      await bridge.outside.setDone(history.id, true)
      await bridge.outside.setDone(worker.id, true)
    })
    expect(screen.getByText('Migrate endpoints')).toBeVisible()
    expect(screen.getByText('Review endpoints')).toBeVisible()
    expect(button(/Earlier sessions/)).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(screen.getByRole('tab', { name: 'Home' }))
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Linear' })) })
    expect(screen.queryByText('Migrate endpoints')).toBeNull()
  })

  it('returns to Linear after a reply continues a 31-day-old conversation under a new run ID', async () => {
    const { bridge, link } = await setup()
    const old = ago(31 * 86_400)
    await act(async () => bridge.addOutside(outsideRow({
      id: 'old', title: 'Old report', provider: 'codex', opensIn: 'codex', folder: '~/work/section',
      linear: { ...link, startedAt: Date.parse(old) }, lastActivityAt: old,
    })))
    click('Expand ENG-8')
    click(/Earlier sessions/)
    await act(async () => { click('Open Old report') })
    fireEvent.change(screen.getByRole('combobox', { name: 'Message' }), { target: { value: 'Continue the report' } })
    await act(async () => { click('Send') })
    expect(await bridge.sessions.list()).toMatchObject([{ kind: 'run', linear: { issueId: link.issueId } }])
    await act(async () => { click('Linear') })
    expect(screen.getAllByText('Old report')).toHaveLength(1)
    expect(screen.getByText(/1 working · 0 needs you/)).toBeVisible()
    expect(screen.queryByText(/Earlier sessions/)).toBeNull()
  })

  it('keeps the visible issue anchored when work expands another branch above it', async () => {
    const { bridge, worker, linear, other } = await setup()
    const last = screen.getByText('Prepare rollout').closest('li')!
    // jsdom has no layout. Give the anchored row a different offset once the three children appear.
    Object.defineProperty(last, 'offsetTop', { get: () => {
      const tree = last.parentElement!.childElementCount === 2 ? 40 : 250
      return screen.queryByText('Direct project worker') ? tree + 64 : tree
    } })
    fireEvent.scroll(scroller(), { target: { scrollTop: 48 } })
    await act(async () => bridge.addOutside(worker))
    expect(scroller().scrollTop).toBe(258)
    const owner = linear.catalog.projects.find(project => project.id !== other.id)!
    await act(async () => bridge.addOutside(outsideRow({ id: 'project-worker', title: 'Direct project worker',
      linear: { ...linear.catalog.scope, startedAt: now, directProjectId: owner.id } })))
    expect(scroller().scrollTop).toBe(322)
  })
})
