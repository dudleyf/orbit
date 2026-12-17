import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { createFixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { TerminalPanel } from '../../src/renderer/terminal/TerminalPanel'
import { sessionKey, type SessionRef } from '../../src/shared/thread'

const { requested, ready, finishLoading, showTerminal, focusTerminal } = vi.hoisted(() => {
  let finishLoading!: () => void
  const ready = new Promise<void>((resolve) => { finishLoading = resolve })
  return { requested: vi.fn(), ready, finishLoading, showTerminal: vi.fn(), focusTerminal: vi.fn() }
})

vi.mock('../../src/renderer/terminal/liveTerminals', async () => {
  requested()
  await ready
  return { showTerminal, focusTerminal, hideTerminal: vi.fn(), fitTerminal: vi.fn(), reclaimSharedSize: vi.fn() }
})

it('loads on first open and gives the terminal screen and focus only to the session still visible', async () => {
  const bridge = createFixtureBridge()
  const first: SessionRef = { type: 'outside', id: 'first' }
  const second: SessionRef = { type: 'outside', id: 'second' }
  const existing = await bridge.terminals.open(second, 'attach', 80, 24)
  const open = vi.spyOn(bridge.terminals, 'open')
  const list = vi.spyOn(bridge.terminals, 'list')
  localStorage.setItem('orbit.terminal.height', '240')

  const { rerender } = render(<></>)
  const hide = () => rerender(<></>)
  expect(requested).not.toHaveBeenCalled()

  rerender(<TerminalPanel bridge={bridge} sessionRef={first} terminalKey={sessionKey(first)} agent={null} onHide={hide} />)
  const pending = screen.getByRole('region', { name: 'Terminal' })
  expect(pending).toHaveStyle({ height: '240px' })
  expect(within(pending).getByRole('status')).toHaveTextContent('Loading terminal…')
  await waitFor(() => expect(requested).toHaveBeenCalledTimes(1))
  expect(list).not.toHaveBeenCalled()
  fireEvent.click(within(pending).getByRole('button', { name: 'Hide terminal' }))
  expect(document.body.style.getPropertyValue('--terminal-panel-height')).toBe('')

  rerender(<TerminalPanel bridge={bridge} sessionRef={second} terminalKey={sessionKey(second)} agent="Claude Code" attach onHide={hide} />)
  finishLoading()
  await screen.findByRole('button', { name: 'End this terminal' })
  expect(list.mock.calls).toEqual([[second]])
  expect(open).not.toHaveBeenCalled()
  // Formatting the bridge as an assertion argument calls plugins.inspect() as a custom formatter.
  expect(showTerminal).toHaveBeenCalledTimes(1)
  const [owner, ...args] = showTerminal.mock.calls[0]!
  expect(owner).toBe(bridge)
  expect(args).toEqual([existing.id, sessionKey(second), expect.any(HTMLElement), expect.any(Function)])
  expect(focusTerminal).toHaveBeenCalledExactlyOnceWith(existing.id)
  expect(screen.getByRole('region', { name: 'Terminal' })).toHaveStyle({ height: '240px' })
})
