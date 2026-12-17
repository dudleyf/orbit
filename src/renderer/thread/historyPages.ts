import type { ThreadItem } from '../../shared/thread'

export const PAGE_SIZE = 80

export interface HistoryPage {
  key: number
  rows: ThreadItem[]
}

/** Keep each message in its existing React parent as rows are inserted or removed above it.
 * Most updates change only the last row. Look up surviving page ends only if a boundary moved. */
export function historyPages(items: ThreadItem[], previous: HistoryPage[]): HistoryPage[] {
  const pages: HistoryPage[] = []
  let positions: Map<string, number> | undefined
  let key = previous.reduce((next, page) => Math.max(next, page.key + 1), 0)
  let start = 0
  for (const page of previous) {
    if (start >= items.length) break
    const { rows } = page
    let end = start + rows.length
    // A notice follows the clock, so it can cross untimed tools when a timed row disappears.
    // Only trust a notice boundary if the same rows still precede it.
    const last = rows.at(-1)!
    if (items[end - 1]?.id !== last.id || (last.kind === 'notice' && !rows.every((row, i) => items[start + i]?.id === row.id))) {
      positions ??= new Map(items.map((item, i) => [item.id, i]))
      end = start
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i]!.kind === 'notice') continue
        const index = positions.get(rows[i]!.id)
        if (index !== undefined && index >= start) {
          end = index + 1
          break
        }
      }
      if (end === start) continue
    }
    if (page === previous.at(-1)) end = Math.max(end, Math.min(items.length, start + PAGE_SIZE))
    // Page a large backfill before the first surviving row. Never split between two survivors:
    // changing either row's React parent would discard its selection, focus or expanded tools.
    if (positions && end - start > 2 * PAGE_SIZE) {
      let first = end
      for (const row of rows) {
        const index = positions.get(row.id)
        if (index !== undefined && index >= start) first = Math.min(first, index)
      }
      while (first - start >= PAGE_SIZE) {
        pages.push({ key: key++, rows: items.slice(start, start + PAGE_SIZE) })
        start += PAGE_SIZE
      }
    }
    const same = end - start === rows.length && rows.every((item, i) => items[start + i] === item)
    pages.push(same ? page : { key: page.key, rows: items.slice(start, end) })
    start = end
  }
  for (; start < items.length; start += PAGE_SIZE) {
    pages.push({ key: key++, rows: items.slice(start, start + PAGE_SIZE) })
  }
  return pages
}
