import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { createFixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { MobileSettings } from '../../src/renderer/MobileSettings'

const button = (name: string) => screen.findByRole('button', { name })

it('keeps a saved pairing available after cancelling a reconnect', async () => {
  const bridge = createFixtureBridge({ mobile: 'offline' })
  render(<MobileSettings bridge={bridge} />)
  fireEvent.click(await button('Reconnect'))
  fireEvent.click(await button('Cancel connection'))
  expect(await button('Reconnect')).toBeEnabled()
  fireEvent.click(await button('Revoke access'))
  expect(await button('Pair iPhone')).toBeEnabled()
})

it.each(['session', 'home'] as const)('shows the paired scope and handles revocation failures for %s', async mobile => {
  const bridge = createFixtureBridge({ mobile })
  vi.spyOn(bridge.mobile, 'act').mockRejectedValueOnce(new Error('Could not revoke access'))
  render(<MobileSettings bridge={bridge} />)
  fireEvent.click(await button('Revoke access'))
  expect(await screen.findByText('Could not revoke access')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent(mobile === 'session' ? 'one session' : 'Orbit Home')
  expect(await button('Revoke access')).toBeEnabled()
})

it('explains a build without helpers and offers no inoperative buttons', async () => {
  render(<MobileSettings bridge={createFixtureBridge({ mobile: 'unavailable' })} />)
  expect(await screen.findByText('Pairing unavailable')).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
})
