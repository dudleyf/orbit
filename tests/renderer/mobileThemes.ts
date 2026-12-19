import { COLOR_THEMES } from '../../src/renderer/theme/color'
import { mobileColors } from '../../src/shared/themes'
import { over, parse, ratio, resolve, tokensOf } from './contrast'

export const mobileThemes = COLOR_THEMES.map(theme => {
  const tokens = tokensOf(theme)
  const token = (name: string) => parse(resolve(tokens, name))
  const colors = mobileColors(name => {
    const [r, g, b, alpha] = token(name)
    return [r, g, b, alpha * 255].map(Math.round)
  })
  if (!colors) throw new Error(`Missing mobile colors for ${theme.id}`)
  // SwiftUI tints card headers and user messages. Keep the strongest tint that
  // preserves desktop's text contrast on both surfaces.
  const primary = token('--fg-primary')
  const backgrounds = ['--status-working', '--status-needs-you', '--status-recent', '--status-ready'].map(name =>
    [token(name), token('--bg-elevation-1')] as const)
  backgrounds.push([token('--fg-accent-blue'), token('--bg-base')])
  const tint = [0.14, 0.1, 0.08, 0.04, 0].find(amount =>
    backgrounds.every(([[r, g, b, a], surface]) => ratio(primary, over([r, g, b, a * amount], surface)) >= 4.5))
  if (tint === undefined) throw new Error(`Insufficient mobile contrast for ${theme.id}`)
  return { id: theme.id, label: theme.label, light: theme.kind === 'light', colors, tint }
})
