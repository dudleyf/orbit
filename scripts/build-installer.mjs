// Render both scales together. electron-builder combines the PNGs into a multi-resolution TIFF for Finder.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'

const build = join(import.meta.dirname, '../build')
const svg = readFileSync(join(build, 'installer.svg'), 'utf8')
const font = readFileSync(join(build, '../src/design-system/fonts/Inter-Variable-latin.woff2'), 'base64')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  for (const scale of [1, 2]) {
    const page = await browser.newPage({ deviceScaleFactor: scale })
    await page.setContent(`<style>@font-face { font-family: Inter; font-weight: 100 900; src: url(data:font/woff2;base64,${font}) }</style>${svg}`)
    await page.evaluate(() => document.fonts.ready)
    await page.locator('svg').screenshot({ path: join(build, scale === 1 ? 'installer.png' : 'installer@2x.png') })
    await page.close()
  }
} finally {
  await browser.close()
}
