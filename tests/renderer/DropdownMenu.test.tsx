import { DropdownMenu } from '@orbit/design-system'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MenuList } from '../../src/renderer/MenuList'

describe('DropdownMenu contextmenu handling', () => {
  it('suppresses the window context menu on menu rows while keeping inputs and textareas unprevented', () => {
    render(
      <div>
        <DropdownMenu>
          <div role="menuitem">Unpin</div>
          <input aria-label="Filter" />
          <textarea aria-label="Notes" />
        </DropdownMenu>
      </div>,
    )

    const rowEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    expect(screen.getByRole('menuitem', { name: 'Unpin' }).dispatchEvent(rowEvent)).toBe(false)

    const inputEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    expect(screen.getByRole('textbox', { name: 'Filter' }).dispatchEvent(inputEvent)).toBe(true)

    const textareaEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    expect(screen.getByRole('textbox', { name: 'Notes' }).dispatchEvent(textareaEvent)).toBe(true)
  })
})

it('preserves a menu’s own width constraints when it fits', () => {
  render(<div><DropdownMenu role="menu" style={{ minWidth: 220, maxWidth: 300 }} /></div>)
  fireEvent.resize(window)
  expect(screen.getByRole('menu')).toHaveStyle({ minWidth: '220px', maxWidth: '300px' })
})

it('brings the active choice into view when arrow keys wrap in a scrolling menu', () => {
  const choose = vi.fn()
  render(
    <div>
      <div role="log" />
      <MenuList
        label="Delegation"
        items={['Off', 'Balanced', 'Economy'].map((label) => ({ label, onSelect: () => choose(label) }))}
        onClose={() => {}}
      />
    </div>,
  )
  const menu = screen.getByRole('menu')
  Object.defineProperties(menu, { scrollHeight: { value: 240 }, clientHeight: { value: 120 } })
  const last = screen.getByRole('menuitem', { name: 'Economy' })
  last.scrollIntoView = vi.fn()
  fireEvent.keyDown(menu, { key: 'ArrowUp' })
  expect(last.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', container: 'nearest' })
  vi.mocked(last.scrollIntoView).mockClear()
  fireEvent.scroll(screen.getByRole('log'))
  expect(last.scrollIntoView).not.toHaveBeenCalled()
  fireEvent.resize(window)
  expect(last.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', container: 'nearest' })
  fireEvent.keyDown(menu, { key: 'Enter' })
  expect(choose).toHaveBeenCalledWith('Economy')
})

it('keeps the keyboard-focused pin visible when the menu is measured again', () => {
  render(
    <div>
      <DropdownMenu>
        <div role="tablist">
          <button role="tab" aria-selected="true">First</button>
          <button role="tab" aria-selected="false" tabIndex={-1}>Last</button>
        </div>
      </DropdownMenu>
    </div>,
  )
  const last = screen.getByRole('tab', { name: 'Last' })
  last.scrollIntoView = vi.fn()
  last.focus()
  fireEvent.resize(window)
  expect(last.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', container: 'nearest' })
})
