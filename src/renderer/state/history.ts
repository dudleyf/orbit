import { viewFromKey, viewKey, type View } from '../views'

export interface Visit {
  key: string
  /** Pixel position when reading older messages. At the end, follow new output instead. */
  scroll?: number
  /** The first mounted row when a visit ends while older history is still being added above it. */
  threadStart?: { id: string; index: number }
}

export interface History {
  entries: Visit[]
  at: number
}

export const initialHistory = (key: string): History => ({ entries: [{ key }], at: 0 })

/** A held reply can be filed after the user has navigated elsewhere. Only rename its own entries. */
export function moveVisits(history: History, from: string, to: string): History {
  if (from === to || !history.entries.some((v) => v.key === from)) return history
  return { ...history, entries: history.entries.map((v) => v.key === from ? { ...v, key: to } : v) }
}

export function visit(history: History, key: string): History {
  const { entries, at } = history
  if (entries[at].key === key) return history
  const next = [...entries.slice(0, at + 1), { key }].slice(-100)
  return { entries: next, at: next.length - 1 }
}

export function destination(history: History, delta: 1 | -1, available: (view: View) => boolean) {
  for (let i = history.at + delta; history.entries[i]; i += delta) {
    const view = viewFromKey(history.entries[i].key)
    if (viewKey(view) !== history.entries[history.at].key && available(view)) return { view, index: i }
  }
  return null
}
