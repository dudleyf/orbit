/** One page read from the newest back: its entries, oldest first, and the cursor of the page before (null at the start). */
export interface ConversationPage<M> {
  messages: M[]
  earlier: string | null
}

/**
 * Two reads' entries together, each once by id: a newer read's copy wins, in the older one's place, and new ones follow
 * in their order. An entry the newer read has unchanged stays the same
 * object, and when nothing was added or changed `older` itself comes back, so a poll that found nothing new renders
 * nothing again.
 */
export function mergeById<M extends { id: string }>(older: M[], newer: readonly M[]): M[] {
  const byId = new Map(older.map((m) => [m.id, m]))
  let changed = false
  for (const m of newer) {
    const had = byId.get(m.id)
    if (had && JSON.stringify(had) === JSON.stringify(m)) continue
    byId.set(m.id, m)
    changed = true
  }
  return changed ? [...byId.values()] : older
}

/**
 * Whether a newest page leaves a gap after what is shown: it does not reach back to the start, and none of its entries
 * is one already shown. More came in between reads than a page holds,
 * so what is shown is set aside for the page, which reads back from there.
 */
export function pageGap<M extends { id: string }>(shown: ConversationPage<M>, page: ConversationPage<M>): boolean {
  if (page.earlier === null) return false
  const known = new Set(shown.messages.map((m) => m.id))
  const fresh = page.messages
  return fresh.length > 0 && !fresh.some((m) => known.has(m.id))
}

/**
 * The page of `items` ending before the item `cursor` names (the newest page for null), and the cursor of the page
 * before it; an empty page when the cursor is not among them (the conversation changed under it).
 */
export function pageOf<M extends { id: string }>(items: readonly M[], cursor: string | null, size: number): ConversationPage<M> {
  const end = cursor === null ? items.length : items.findIndex((i) => i.id === cursor)
  if (end === -1) return { messages: [], earlier: null }
  const start = Math.max(0, end - size)
  return { messages: items.slice(start, end), earlier: start > 0 ? items[start]!.id : null }
}
