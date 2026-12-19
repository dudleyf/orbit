import { createHash } from 'node:crypto'
import type { MobileState } from './explore'
import { mobileSummary, mobileSummaryEvent } from './home'
import type { MobileDeps } from './run'

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const active = (state: MobileState) => state === 'working' || state === 'needsYou'

export function mobileAlerts(deps: MobileDeps, peer: string) {
  // Keep links from older phones valid and give both endpoints the same keys.
  const link = (session: string) => digest([peer, session])

  // Represent a set of outstanding requests by one event. Closing a subset
  // does not ask the user again. Unobserved, already closed requests never count.
  type Waiting = { open: Set<string>; event: string }
  let waiting = new Map<string, Waiting>()

  function snapshot() {
    const next = new Map<string, Waiting>()
    const cards = mobileSummary(deps)
    const counts = { working: 0, needsYou: 0, completed: 0, failed: 0 }
    for (const { state } of cards) counts[state === 'idle' ? 'completed' : state]++
    // Home orders eligible cards by activity. Give active cards priority while
    // keeping that order within each group.
    const items = cards.sort((a, b) => Number(active(b.state)) - Number(active(a.state)))
      .slice(0, 200).map(({ session, state }) => {
        const key = link(session)
        const { identity, at, open } = mobileSummaryEvent(deps, session, state)
        const before = waiting.get(key)
        const event = before && open?.length && open.every(id => before.open.has(id))
          ? before.event : digest([key, session, state, identity])
        if (open) next.set(key, { open: new Set(open), event })
        return { key, state, event, at }
      })
    waiting = next
    const summary = {
      ...counts, items, available: false, registeredDevice: false, registeredActivity: false, failedPush: false,
    }
    return { cards, summary }
  }

  return {
    summary() {
      return { status: 'ok', explore: JSON.stringify(snapshot().summary) }
    },
    foreground(request: Record<string, unknown>) {
      const { cards, summary } = snapshot()
      const session = typeof request.session === 'string'
        ? cards.find(card => link(card.session) === request.session)?.session
        : undefined
      const viewing = cards.find(card => card.session === request.id)
      return { status: 'ok', session, explore: JSON.stringify({ ...summary, viewing: viewing && link(viewing.session) }) }
    },
  }
}
