import type { KeyboardEvent } from 'react'

/** Move focus through the pin list without opening a session until the user confirms. */
export function rovingFocus(e: KeyboardEvent<HTMLElement>): void {
  const run = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'))
  const at = run.indexOf(document.activeElement as HTMLElement)
  if (at === -1) return
  const n = run.length
  const next =
    e.key === 'ArrowDown' || e.key === 'ArrowRight' ? (at + 1) % n
    : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? (at - 1 + n) % n
    : e.key === 'Home' ? 0
    : e.key === 'End' ? n - 1
    : -1
  if (next === -1) return
  e.preventDefault()
  run[next]?.focus()
}
