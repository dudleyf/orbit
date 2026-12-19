import { screen, within } from '@testing-library/react'

/** The panel beside a session with side sessions: "Side sessions", or "Side sessions and subagents". */
export const findFamilyPanel = () => screen.findByRole('complementary', { name: /^Side sessions/ })
export const queryFamilyPanel = () => screen.queryByRole('complementary', { name: /^Side sessions/ })

/** The panel's pinned row: the family's top session. */
export const sessionRow = (panel: HTMLElement) => within(panel).getByRole('button', { name: /^Session/ })

/** A side session's row in the panel, by its title. */
export const sideRow = (panel: HTMLElement, title: string) =>
  within(panel).getByRole('button', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b.*Side session`) })

/** How many side sessions the panel lists. */
export const sideCount = (panel: HTMLElement) => within(panel).queryAllByRole('img', { name: 'Side session' }).length
