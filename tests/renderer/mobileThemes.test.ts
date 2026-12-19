import { expect, it } from 'vitest'
import { COLOR_THEMES } from '../../src/renderer/theme/color'
import { mobileThemes } from './mobileThemes'

it('builds the iPhone picker in desktop order with packed sRGB colors and the same light and dark modes', () => {
  expect(mobileThemes.map(({ id, label, light }) => [id, label, light])).toEqual(
    COLOR_THEMES.map(theme => [theme.id, theme.label, theme.kind === 'light']),
  )
  expect(mobileThemes[0]).toMatchObject({ id: 'default', colors: { canvas: 0x181818ff, accent: 0x339cffff, secondary: 0xffffffb3 } })
  expect(mobileThemes.find(t => t.id === 'light')).toMatchObject({ colors: { canvas: 0xffffffff, accent: 0x0b63ceff } })
  for (const theme of mobileThemes) {
    for (const key of ['canvas', 'primary', 'secondary', 'accent', 'working', 'needsYou', 'recent', 'ready', 'warning', 'border', 'surface']) {
      expect(theme.colors[key]! & 255, theme.id + ' ' + key).toBeGreaterThan(0)
    }
  }
})

it('reduces tint on low-contrast card headers while retaining the default tint elsewhere', () => {
  expect(mobileThemes.find(t => t.id === 'solarized-dark')?.tint).toBe(0.04)
  expect(mobileThemes.find(t => t.id === 'solarized-light')?.tint).toBeLessThan(0.14)
  expect(mobileThemes.find(t => t.id === 'one-dark-pro')?.tint).toBeLessThan(0.14)
  expect(mobileThemes[0]?.tint).toBe(0.14)
})
