// Build with ORBIT_FIXTURES=1 pnpm build, then node scripts/bench-interactions.mjs [renderer directory] [history size] [--full].
// Uses local Chrome, a production renderer and an in-memory bridge. No running Orbit, provider or user data required.
// The time to the task after a rendering opportunity approximates presentation. This excludes native IPC and disk reads.
import assert from 'node:assert/strict'
import { basename, resolve } from 'node:path'
import { chromium } from 'playwright'

const args = process.argv.slice(2).filter((arg) => arg !== '--full')
const full = process.argv.includes('--full')
const root = resolve(args[0] ?? 'out/renderer')
const count = Number(args[1] ?? 2400)
assert(Number.isSafeInteger(count) && count >= 60, 'Use at least 60 rows so the thread scrolls')
const switches = 12

// Runs before the fixture bridge is installed. The two pinned runs have separate drafts and the same mix of messages.
function workload({ count, full }) {
  const items = Array.from({ length: count }, (_, i) => {
    const id = 'message' + i
    if (i % 3 === 0) return { id, at: null, kind: 'user', text: 'Check the changes for issue ' + i + ' and report any regression.' }
    if (i % 3 === 1) return { id, kind: 'tools', calls: [{ name: 'Read', summary: 'src/main/app.ts' }, { name: 'Bash', summary: 'node --run test' }] }
    const text = '**Result ' + i + '** for the session renderer. The latest check of `src/main/app.ts` passed.\n\n- Kept the existing behavior.\n- Added tests for changes under load.'
    const code = i % 12 === 2 ? '\n\n```ts\nconst result = await check(' + i + ')\n```' : ''
    return { id, at: null, kind: 'assistant', text: text + code }
  })
  const ids = ['p1', 'l2']
  const listeners = new Set()
  const stats = window.stats = { tick: 0, keys: [], duringLoad: [], frames: [], recent: [], complete: [] }
  // Clone at the simulated IPC boundary. Compare the same renderer and stream with full snapshots or updates.
  const transfers = stats.transfers = []
  const transfer = (payload, rows) => {
    const started = performance.now()
    const copy = structuredClone(payload)
    transfers.push({ rows, ms: performance.now() - started })
    return copy
  }
  let bridge
  Object.defineProperty(window, 'orbit', {
    get: () => bridge,
    set(b) {
      bridge = b
      stats.supportsUpdates = !!b.sessions.threadUpdate
      const listen = b.onChange, thread = b.sessions.thread, list = b.sessions.list, layout = b.board.layout
      b.onChange = (fn) => {
        listeners.add(fn)
        const off = listen(fn)
        return () => { listeners.delete(fn); off() }
      }
      b.board.layout = async () => {
        const rows = await list()
        stats.pins = ids.map((id) => rows.find((row) => row.id === id).cardKey)
        return { ...await layout(), pinned: stats.pins }
      }
      const update = b.sessions.threadUpdate
      if (full) delete b.sessions.threadUpdate
      else if (update) b.sessions.threadUpdate = async (...args) => {
        const reply = await update(...args)
        return transfer(reply, reply.changes?.items.length ?? reply.data.thread?.items.length ?? 0)
      }
      b.sessions.thread = async (ref, options) => {
        const data = await thread(ref, options)
        if (!ids.includes(ref.id)) return data
        const latest = { id: 'latest', kind: 'assistant', text: 'Latest ' + ref.id + ' update ' + stats.tick, at: null }
        const snapshot = { ...data, thread: { items: [...items, latest] } }
        return full || !update ? transfer(snapshot, count + 1) : snapshot
      }
      b.sessions.list = async (requested) => (await list(requested)).map((row) =>
        ids.includes(row.id) ? { ...row, lastActivityAt: new Date().toISOString() } : row)
    },
  })
  stats.start = () => setInterval(() => {
    stats.tick++
    for (const fn of listeners) fn({ kind: 'sessions', runIds: ids })
  }, 75)
  const afterFrame = (fn) => requestAnimationFrame(() => setTimeout(fn, 0))
  const thread = () => document.querySelector('ol[aria-label="Thread"]')
  stats.scroll = () => thread().parentElement.parentElement
  addEventListener('pointerdown', (event) => {
    const pin = event.target.closest('[data-pin]')?.dataset.pin
    if (!pin) return
    const id = ids[stats.pins.indexOf(pin)]
    let shown = false
    const check = () => {
      const list = thread()
      if (list?.lastElementChild?.textContent.includes('Latest ' + id + ' update')) {
        const scroller = stats.scroll()
        const bottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
        if (!shown && bottom <= 1) {
          shown = true
          stats.recent.push(performance.now() - event.timeStamp)
        }
        if (shown && list.childElementCount >= count + 1 && list.firstElementChild.textContent.includes('issue 0 ')) return stats.complete.push(performance.now() - event.timeStamp)
      }
      afterFrame(check)
    }
    afterFrame(check)
  }, true)
  addEventListener('keydown', (event) => {
    if (event.target.tagName !== 'TEXTAREA' || event.key.length !== 1) return
    const loading = thread().childElementCount < count + 1
    afterFrame(() => {
      const ms = performance.now() - event.timeStamp
      stats.keys.push(ms)
      if (loading) stats.duringLoad.push(ms)
    })
  }, true)
  stats.record = () => {
    let last
    stats.recording = true
    requestAnimationFrame(function frame(t) {
      if (!stats.recording) return
      if (last) stats.frames.push(t - last)
      last = t
      requestAnimationFrame(frame)
    })
  }
}

function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const percentile = (p) => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(1))
  return { samples: values.length, medianMs: percentile(0.5), p95Ms: percentile(0.95) }
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== 'http://fixture.local') return route.abort()
    const path = url.pathname === '/' ? 'index.html' : 'assets/' + basename(url.pathname)
    await route.fulfill({ path: resolve(root, path) }).catch(() => route.abort())
  })
  await page.addInitScript(workload, { count, full })
  await page.goto('http://fixture.local/', { waitUntil: 'networkidle' })
  const pins = await page.evaluate(() => window.stats.pins)
  assert(pins, 'Build the renderer with ORBIT_FIXTURES=1 first')
  if (!full) assert(await page.evaluate(() => window.stats.supportsUpdates), 'Use a renderer with threadUpdate or pass --full')
  await page.evaluate(() => { window.stats.timer = window.stats.start() })
  for (let i = 0; i <= switches; i++) {
    await page.locator('[role=tab][data-pin="' + pins[i % 2] + '"]').click()
    await page.waitForFunction((n) => window.stats.complete.length === n, i + 1)
  }
  await page.evaluate(() => { window.stats.transfers.length = 0 })
  const box = page.getByRole('combobox', { name: 'Message', exact: true })
  await box.click()
  const input = 'review the live session updates while typing'
  await page.keyboard.type(input, { delay: 35 })
  assert.equal(await box.inputValue(), input)
  await page.waitForFunction((n) => window.stats.keys.length === n, input.length)
  await page.mouse.move(670, 405)
  const top = await page.evaluate(() => { window.stats.record(); return window.stats.scroll().scrollTop })
  for (let i = 0; i < 42; i++) {
    await page.mouse.wheel(0, -130)
    await page.waitForTimeout(16)
  }
  const result = await page.evaluate(() => {
    const s = window.stats
    s.recording = false
    clearInterval(s.timer)
    return { transfers: s.transfers, recent: s.recent, complete: s.complete, keys: s.keys, frames: s.frames, top: s.scroll().scrollTop, updates: s.tick }
  })
  assert(result.transfers.length > 0, 'The stream should refresh the thread')
  const maxRowsPerRefresh = Math.max(...result.transfers.map((t) => t.rows))
  assert.equal(maxRowsPerRefresh, full ? count + 1 : 1, 'Unexpected transfer for a single streaming edit')
  assert(result.top < top, 'The wheel should move the thread')
  // Also type immediately on switching, and count keys that land before history is ready.
  await page.evaluate(() => { window.stats.keys = []; window.stats.timer = window.stats.start() })
  await page.locator('[role=tab][data-pin="' + pins[1] + '"]').click()
  await page.waitForFunction((n) => window.stats.recent.length === n, switches + 2)
  await box.evaluate((el) => el.focus())
  await page.keyboard.type(input, { delay: 9 })
  assert.equal(await box.inputValue(), input)
  await page.waitForFunction((n) => window.stats.keys.length === n, input.length)
  const early = await page.evaluate(() => { clearInterval(window.stats.timer); return { keys: window.stats.keys, duringLoad: window.stats.duringLoad } })
  assert.deepEqual(errors, [])
  console.log({
    count, updates: result.updates, firstOpenMs: +result.recent[0].toFixed(1),
    mode: full ? 'full' : 'incremental', maxRowsPerRefresh,
    refreshClone: distribution(result.transfers.map((t) => t.ms)),
    switchToLatest: distribution(result.recent.slice(1)), switchToFullHistory: distribution(result.complete.slice(1)),
    keyToFrame: distribution(result.keys), keyAfterSwitch: distribution(early.keys),
    keyDuringLoad: early.duringLoad.length ? distribution(early.duringLoad) : { samples: 0 },
    scrollFrameGap: distribution(result.frames),
    scrollGapsOver25ms: result.frames.filter((ms) => ms > 25).length,
  })
} finally {
  await browser.close()
}
