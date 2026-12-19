import type { DatabaseSync } from 'node:sqlite'
import { APPEARANCE_KEY, checkWindowGround, parseAppearance, THEME_ID, WINDOW_GROUND_KEY } from '../../shared/themes'
import { getSetting } from '../store/settings'

// Include only the chosen color on authenticated reads, inside the page's byte budget.
// Older phones ignore this field. A broken preference must never block a read.
export function mobileTheme(db: DatabaseSync) {
  try {
    const id = parseAppearance(getSetting(db, APPEARANCE_KEY)).color
    if (id && THEME_ID.test(id)) {
      const raw = getSetting(db, WINDOW_GROUND_KEY)
      const ground = raw && checkWindowGround(JSON.parse(raw))
      if (ground && ground.customTheme?.id === id) return { ...ground.customTheme, light: ground.kind === 'light' }
      return { id }
    }
  } catch { /* Fall through to Orbit's default. */ }
  return { id: 'default' }
}
