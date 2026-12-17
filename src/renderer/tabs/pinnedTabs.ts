import { arrangeBoard, cardTitle, childPinCardKey, sessionToOpen } from '../../shared/board'
import type { BoardCard } from '../../shared/board'
import { familyMembers, rowTitle } from '../../shared/outside'
import type { Placement, SessionFamily } from '../../shared/outside'
import type { BoardLayout, OutsideRow } from '../../shared/types'
import { sessionView, viewKey } from '../views'
import type { View } from '../views'

/**
 * A pinned card or child session as a tab: what it shows, what a click opens and which views it stands for.
 */
export interface PinnedTab {
  /** A board card or the child at its own placement. Its key is the one BoardLayout.pinned holds. */
  card: BoardCard | (Placement & { kind: 'child'; key: string; row: OutsideRow; lead?: never })
  /** The session's title, or the group's label. */
  title: string
  /** The view a click opens; null for a group with no member waiting: the board, scrolled to the group's card. */
  opens: View | null
  /** The view keys that select this tab: the pinned child's thread, or the card's sessions and their side sessions. */
  selects: string[]
}

const rowView = (row: OutsideRow): View => sessionView({ type: row.kind, id: row.id })

function tabOf(card: BoardCard): PinnedTab {
  const opens = sessionToOpen(card)
  const families = card.kind === 'session' ? [card.family] : card.members
  return {
    card,
    title: cardTitle(card),
    opens: opens && rowView(opens),
    selects: families.flatMap((f) => [f.row, ...f.children.map((c) => c.row)]).map((row) => viewKey(rowView(row))),
  }
}

function childTab(key: string, { row, placement }: SessionFamily['children'][number]): PinnedTab {
  const opens = rowView(row)
  return {
    card: { ...placement, kind: 'child', key, row },
    title: rowTitle(row),
    opens,
    selects: [viewKey(opens)],
  }
}

/**
 * The pins as tabs: the leading card's (the dot's) first, then the rest in pin order. Card tabs match the board's
 * status and waiting member. Child pins use the child row's status and open its thread directly.
 */
export function pinnedTabs(families: SessionFamily[], layout: BoardLayout): PinnedTab[] {
  if (layout.pinned.length === 0) return []
  const cards = new Map(arrangeBoard(families, layout).map((c) => [c.key, c]))
  const childKeys = new Set(layout.pinned.flatMap((key) => childPinCardKey(key) ?? []))
  const members = new Map<string, SessionFamily['children'][number]>()
  if (childKeys.size) {
    for (const family of families) {
      for (const member of familyMembers(family)) {
        if (childKeys.has(member.row.cardKey)) members.set(member.row.cardKey, member)
      }
    }
  }
  const tabs = layout.pinned.flatMap((key) => {
    const childKey = childPinCardKey(key)
    const child = childKey && members.get(childKey)
    if (child) return [childTab(key, child)]
    const card = cards.get(key)
    return card ? [tabOf(card)] : []
  })
  return [...tabs.filter((t) => t.card.lead), ...tabs.filter((t) => !t.card.lead)]
}
