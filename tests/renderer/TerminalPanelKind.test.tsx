import { render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { createFixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { TerminalPanel } from '../../src/renderer/terminal/TerminalPanel'
import { sessionKey, type SessionRef } from '../../src/shared/thread'

const { ready, finishLoading } = vi.hoisted(() => {
  let finishLoading!: () => void
  const ready = new Promise<void>((resolve) => { finishLoading = resolve })
  return { ready, finishLoading }
})

vi.mock('../../src/renderer/terminal/liveTerminals', async () => {
  await ready
  return { showTerminal: vi.fn(), focusTerminal: vi.fn(), hideTerminal: vi.fn(), fitTerminal: vi.fn(), reclaimSharedSize: vi.fn() }
})

it('opens the shell when a run gains an agent while the terminal module is loading', async () => {
  const bridge = createFixtureBridge()
  const sessionRef: SessionRef = { type: 'run', id: 'first-turn' }
  const props = { bridge, sessionRef, terminalKey: sessionKey(sessionRef), onHide: vi.fn() }
  const open = vi.spyOn(bridge.terminals, 'open')

  const { rerender } = render(<TerminalPanel {...props} agent={null} />)
  expect(screen.getByText('Loading terminal…')).toBeInTheDocument()
  rerender(<TerminalPanel {...props} agent="Claude Code" />)
  expect(open).not.toHaveBeenCalled()
  finishLoading()

  await waitFor(() => expect(open).toHaveBeenCalledTimes(1))
  expect(open).toHaveBeenCalledWith(sessionRef, 'shell', 80, 24)
  expect(screen.getByRole('radio', { name: 'Shell' })).toBeChecked()
})
