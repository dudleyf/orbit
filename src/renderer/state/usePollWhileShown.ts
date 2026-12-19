import { useCallback, useEffect, useRef } from 'react'
import { useDocumentVisible } from './attended'
import { useCovered } from './covered'

type Read = (() => Promise<void>) | null
type PollState = { read: Read; settledAt: number; failed: boolean; pending: Promise<void> | null }
const fresh = (read: Read): PollState => ({ read, settledAt: -Infinity, failed: false, pending: null })

/**
 * Runs `read` while the view can be seen (not covered by Settings, the window not hidden): at once, then
 * everyMs after each read settles, or 15_000 after one that rejected. Measured from
 * when a read settles, so a read that hangs until it times out is not followed straight away by another; and seen
 * again, a view reads only when a read is due, so hiding and showing it sends nothing extra. The poll waits for a read
 * under way. Returns a read now (a Try again): it starts at once, even while one is under way, and only the last one
 * started sets when the next is due. `read` should be stable: a new one starts over; null polls nothing. `everyMs` changes the pace from the
 * next read on (a quicker one reads at once when that much has passed since the last).
 */
export function usePollWhileShown(read: Read, everyMs: number): () => Promise<void> {
  // A new read starts over: nothing of the last one's timing or answer carries to it. Kept in a ref (a memo may be
  // dropped), made again when `read` changes.
  const held = useRef<PollState>(fresh(read))
  if (held.current.read !== read) held.current = fresh(read)
  const state = held.current
  const readNow = useCallback((): Promise<void> => {
    // Only the last read started sets when the next is due.
    const settle = (failed: boolean) => () => {
      if (state.pending === mine) Object.assign(state, { failed, settledAt: Date.now(), pending: null })
    }
    if (!read) return Promise.resolve()
    const mine: Promise<void> = read().then(settle(false), settle(true))
    state.pending = mine
    return mine
  }, [read, state])

  const visible = useDocumentVisible()
  const covered = useCovered()
  const shown = visible && !covered
  useEffect(() => {
    if (!shown || !read) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = () => {
      if (!live) return
      if (state.pending) return void state.pending.then(next)
      const due = state.settledAt + (state.failed ? 15_000 : everyMs) - Date.now()
      if (due > 0) timer = setTimeout(next, due)
      else void readNow().then(next)
    }
    next()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [readNow, read, shown, state, everyMs])
  return readNow
}
