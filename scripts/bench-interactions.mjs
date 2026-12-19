// Build with ORBIT_FIXTURES=1 pnpm build, then node scripts/bench-interactions.mjs [renderer directory] [history size] [--full] [--typing] [--busy-home].
// Uses local Chrome, a production renderer and an in-memory bridge. No running Orbit, provider or user data required.
// Chrome Event Timing reports slow keys through presentation. A post-frame timer can run much later,
// so keep that diagnostic separate. All these measurements exclude native IPC and disk reads.
import assert from 'node:assert/strict'
import { basename, resolve } from 'node:path'
import { chromium } from 'playwright'

const args = process.argv.slice(2).filter((arg) => arg !== '--full' && arg !== '--typing' && arg !== '--busy-home')
const busyHome = process.argv.includes('--busy-home')
const typing = busyHome || process.argv.includes('--typing')
const full = process.argv.includes('--full')
const root = resolve(args[0] ?? 'out/renderer')
const count = Number(args[1] ?? 2400)
assert(Number.isSafeInteger(count) && count >= 60, 'Use at least 60 rows so the thread scrolls')
const switches = 12
const wheelSteps = 42
const wheelStepPx = 130
const scrollTolerancePx = 2
const keyDelayMs = 35

// Runs before the fixture bridge is installed. The two pinned runs have separate drafts and the same mix of messages.
function workload({ count, full, busyHome }) {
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
  const stats = window.stats = { tick: 0, keys: [], frames: [], recent: [] }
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
      b.sessions.list = async (requested) => {
        const rows = await list(requested)
        // Stress a large board with active runs. Only the two real fixture rows stream updates.
        if (busyHome && !requested) {
          const run = rows.find((row) => row.id === ids[0])
          for (let i = 0; i < 240; i++) {
            const id = 'busy-' + i
            rows.push({ ...run, id, cardKey: 'run:' + id, nativeRef: null, parentId: null, title: 'Busy card ' + i })
          }
        }
        return rows.map((row) => {
          if (!ids.includes(row.id)) return row
          const title = busyHome && row.id === ids[0] ? 'Streaming card ' + stats.tick : row.title
          return { ...row, title, lastActivityAt: new Date().toISOString() }
        })
      }
    },
  })
  stats.start = () => setInterval(() => {
    stats.tick++
    for (const fn of listeners) fn({ kind: 'sessions', runIds: ids })
  }, 75)
  const afterFrame = (fn) => requestAnimationFrame(() => setTimeout(fn, 0))
  const thread = () => document.querySelector('ol[aria-label="Thread"]')
  stats.scroll = () => thread().parentElement.parentElement
  stats.settle = () => new Promise((resolve) => afterFrame(() => afterFrame(resolve)))
  stats.scrollPosition = () => {
    const scroller = stats.scroll()
    const maxTop = scroller.scrollHeight - scroller.clientHeight
    return { maxTop, fromBottom: Math.max(0, maxTop - scroller.scrollTop) }
  }
  const messageRows = (list) => list.querySelectorAll(
    ':scope > li:not([data-thread-page]):not([aria-hidden="true"]):not([aria-label="Where you left off"]), :scope > [data-thread-page] > ol > li:not([aria-label="Where you left off"])',
  )
  // Read only the boundary message in the timed probes. A page wrapper holds many messages.
  const boundaryMessage = (list, edge) => {
    const outer = list?.[edge]
    const row = outer?.hasAttribute('data-thread-page') ? outer.firstElementChild?.[edge] : outer
    return row?.getAttribute('aria-label') === 'Where you left off' ? row.nextElementSibling : row
  }
  stats.complete = () => boundaryMessage(thread(), 'firstElementChild')?.textContent.includes('issue 0 ')
  stats.latestReplyText = (list = thread()) => boundaryMessage(list, 'lastElementChild')?.textContent.trim() ?? ''
  stats.mounted = () => {
    const list = thread()
    const rows = messageRows(list).length
    const walker = document.createTreeWalker(list, NodeFilter.SHOW_ALL)
    let domNodes = 0
    while (walker.nextNode()) domNodes++
    return { rows, domNodes }
  }
  stats.readingAnchor = (item) => {
    const viewport = stats.scroll().getBoundingClientRect()
    const rows = messageRows(thread())
    // Start below the clipped top edge when picking an anchor. Look across the full viewport when finding it again.
    const start = item === undefined ? viewport.top + viewport.height / 4 : viewport.top
    let lo = 0, hi = rows.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (rows[mid].getBoundingClientRect().bottom > start) hi = mid
      else lo = mid + 1
    }
    for (let i = lo; i < rows.length; i++) {
      const y = rows[i].getBoundingClientRect().top
      if (y >= viewport.bottom) break
      // Only immutable fixture rows with unique text can identify the same message across renders.
      const id = rows[i].textContent.match(/^(?:Check the changes for issue |Result )(\d+)\b/)?.[1]
      if (id !== undefined && (item === undefined || item === id)) return { item: id, y }
    }
    return null
  }
  addEventListener('pointerdown', (event) => {
    const pin = event.target.closest('[data-pin]')?.dataset.pin
    if (!pin) return
    const id = ids[stats.pins.indexOf(pin)]
    const check = () => {
      const list = thread()
      if (stats.latestReplyText(list).includes('Latest ' + id + ' update')) {
        const scroller = stats.scroll()
        const bottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
        if (bottom <= 1) return stats.recent.push(performance.now() - event.timeStamp)
      }
      afterFrame(check)
    }
    afterFrame(check)
  }, true)
  // Time the synchronous input handlers separately from waiting for a frame.
  let start
  stats.handlers = []
  addEventListener('input', () => { start = performance.now() }, true)
  addEventListener('input', (event) => {
    if (event.target.tagName === 'TEXTAREA') stats.handlers.push(performance.now() - start)
  })
  addEventListener('keydown', (event) => {
    if (event.target.tagName !== 'TEXTAREA' || event.key.length !== 1) return
    const list = thread()
    // Sample rendered changes between keystrokes, excluding setup and frame waits.
    if (stats.trialLength && (list || busyHome)) {
      const progress = () => list ? stats.latestReplyText(list) : document.querySelector('li[aria-label^="Streaming card "]')?.ariaLabel
      if (!stats.handlers.length) stats.firstUpdate = progress()
      if (stats.handlers.length === stats.trialLength - 1) stats.lastUpdate = progress()
    }
    afterFrame(() => stats.keys.push(performance.now() - event.timeStamp))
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

// Focus the visible box in the page. An accessibility query over the entire transcript
// before the first key can take longer than loading history itself.
async function typingTrial(page, name) {
  const input = 'check the changes in the renderer and report any regressions while i type'
  await page.evaluate((trialLength) => {
    const box = document.querySelector('textarea[aria-label="Message"]')
    box.focus()
    // Event Timing omits short events and rounds duration. Count slow keys, never
    // compute percentiles over only the events that reached the reporting threshold.
    const since = performance.now()
    const durations = []
    const collect = (entries) => {
      for (const e of entries) {
        if (e.name === 'keydown' && e.target === box && e.startTime >= since) durations.push(e.duration)
      }
    }
    const observer = new PerformanceObserver((list) => collect(list.getEntries()))
    observer.observe({ type: 'event', durationThreshold: 16 })
    window.stats.finishTiming = () => {
      collect(observer.takeRecords())
      observer.disconnect()
      return {
        reported: durations.length,
        maxMs: durations.length ? Math.max(...durations) : null,
        over50ms: durations.filter((ms) => ms > 50).length,
      }
    }
    Object.assign(window.stats, { handlers: [], keys: [], trialLength, firstUpdate: null, lastUpdate: null })
  }, input.length)
  await page.keyboard.type(input, { delay: 12 })
  await page.waitForFunction((n) => window.stats.keys.length === n, input.length)
  const result = await page.evaluate(async () => {
    await window.stats.settle()
    const { keys, handlers, firstUpdate, lastUpdate, finishTiming } = window.stats
    return { keys, handlers, firstUpdate, lastUpdate, eventTiming: finishTiming(), text: document.activeElement.value }
  })
  assert.equal(result.text, input)
  assert.equal(result.handlers.length, input.length)
  assert(result.eventTiming.reported <= input.length, 'Unexpected key events from another trial')
  console.log(name, {
    handler: distribution(result.handlers),
    keydownEventTiming: result.eventTiming,
    keyToPostFrameTask: distribution(result.keys),
  })
  return result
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
  await page.addInitScript(workload, { count, full, busyHome })
  await page.goto('http://fixture.local/', { waitUntil: 'networkidle' })
  const pins = await page.evaluate(() => window.stats.pins)
  assert(pins, 'Build the renderer with ORBIT_FIXTURES=1 first')
  if (!full) assert(await page.evaluate(() => window.stats.supportsUpdates), 'Use a renderer with threadUpdate or pass --full')
  await page.evaluate(() => { window.stats.timer = window.stats.start() })
  if (typing) {
    if (busyHome) assert.equal(await page.locator('li[aria-label^="Busy card "]').count(), 240)
    const home = await typingTrial(page, busyHome ? 'Busy Home' : 'Home')
    if (busyHome) assert(home.firstUpdate && home.lastUpdate && home.firstUpdate !== home.lastUpdate, 'Expected a live card while typing')
    await switchComposer(page, pins[0])
    await typingTrial(page, 'Opening session')
    await page.waitForFunction(() => window.stats.recent.length === 1)
    console.log('Mounted after typing', await initialHistory(page))
    await page.locator('textarea[aria-label="Message"]').fill('')
    const loaded = await typingTrial(page, 'Loaded session')
    assert(loaded.firstUpdate && loaded.lastUpdate && loaded.firstUpdate !== loaded.lastUpdate, 'Expected a live reply while typing')
    assert.deepEqual(errors, [])
  } else await interactions(page, pins, errors)
} finally {
  await browser.close()
}

async function interactions(page, pins, errors) {
  for (let i = 0; i <= switches; i++) {
    await page.getByRole('button', { name: 'Pins', exact: true }).click()
    await page.locator('[role=tab][data-pin="' + pins[i % 2] + '"]').click()
    await page.waitForFunction((n) => window.stats.recent.length === n, i + 1)
  }
  const mountedAtLatest = await initialHistory(page)
  await page.evaluate(() => { window.stats.transfers.length = 0 })
  const box = page.getByRole('combobox', { name: 'Message', exact: true })
  await box.click()
  const input = 'review the live session updates while typing'
  await page.keyboard.type(input, { delay: keyDelayMs })
  assert.equal(await box.inputValue(), input)
  await page.waitForFunction((n) => window.stats.keys.length === n, input.length)
  await page.mouse.move(670, 405)
  const scrollStart = await page.evaluate(() => {
    const position = window.stats.scrollPosition()
    window.stats.record()
    return position
  })
  assert(scrollStart.fromBottom <= scrollTolerancePx, 'The wheel trial should start at the latest message')
  for (let i = 0; i < wheelSteps; i++) {
    await page.mouse.wheel(0, -wheelStepPx)
    await page.waitForTimeout(16)
  }
  const result = await page.evaluate(async () => {
    const s = window.stats
    s.recording = false
    clearInterval(s.timer)
    // Let the last wheel event reach the compositor before reading layout, outside the timed frame samples.
    await s.settle()
    return { transfers: s.transfers, recent: s.recent, keys: s.keys, frames: s.frames, scrollEnd: s.scrollPosition(), updates: s.tick }
  })
  assert(result.transfers.length > 0, 'The stream should refresh the thread')
  const maxRowsPerRefresh = Math.max(...result.transfers.map((t) => t.rows))
  assert.equal(maxRowsPerRefresh, full ? count + 1 : 1, 'Unexpected transfer for a single streaming edit')
  const { scrollEnd } = result
  const requestedPx = wheelSteps * wheelStepPx
  const expected = scrollStart.fromBottom + requestedPx
  const rangeChangePx = scrollEnd.maxTop - scrollStart.maxTop
  // Content can change the range during the wheel burst. Pixels below the reader add to their distance from the end,
  // while pixels above can leave it unchanged. A short thread can hit the top before or after its range changes.
  const clamp = (distance) => Math.max(0, Math.min(scrollEnd.maxTop, distance))
  const minExpectedPx = clamp(Math.min(scrollStart.maxTop, expected) + Math.min(0, rangeChangePx))
  const maxExpectedPx = clamp(expected + Math.max(0, rangeChangePx))
  const scrollDistance = { requestedPx, actualFromBottomPx: scrollEnd.fromBottom, minExpectedPx, maxExpectedPx, rangeChangePx }
  assert(
    scrollEnd.fromBottom > scrollStart.fromBottom &&
    scrollEnd.fromBottom >= minExpectedPx - scrollTolerancePx &&
    scrollEnd.fromBottom <= maxExpectedPx + scrollTolerancePx,
    'Unexpected wheel movement: ' + JSON.stringify(scrollDistance),
  )

  const mountedScrolled = await page.evaluate(() => window.stats.mounted())
  await box.fill('')
  const readingStart = await page.evaluate(async () => {
    const s = window.stats
    await s.settle()
    s.keys = []
    const transfers = s.transfers.length
    s.timer = s.start()
    return { anchor: s.readingAnchor(), fromBottom: s.scrollPosition().fromBottom, transfers, latestReply: s.latestReplyText() }
  })
  assert(readingStart.fromBottom > scrollTolerancePx, 'The scrolled typing trial should start above the latest message')
  assert(readingStart.anchor, 'The scrolled typing trial should start with an identifiable message in view')
  const replyPattern = /^(Latest \w+ update )(\d+)$/
  const beforeReply = readingStart.latestReply.match(replyPattern)
  assert(beforeReply, 'The latest reply should be rendered before scrolled typing')
  await page.keyboard.type(input, { delay: keyDelayMs })
  assert.equal(await box.inputValue(), input)
  await page.waitForFunction((n) => window.stats.keys.length === n, input.length)
  const scrolledTyping = await page.evaluate(async (item) => {
    const s = window.stats
    clearInterval(s.timer)
    await s.settle()
    return { keys: s.keys, anchor: s.readingAnchor(item), transfers: s.transfers.length, latestReply: s.latestReplyText() }
  }, readingStart.anchor.item)
  assert(scrolledTyping.transfers > readingStart.transfers, 'The stream should refresh during scrolled typing')
  const afterReply = scrolledTyping.latestReply.match(replyPattern)
  assert(afterReply?.[1] === beforeReply[1] && Number(afterReply[2]) > Number(beforeReply[2]),
    'The rendered latest reply should advance during scrolled typing')
  assert(scrolledTyping.anchor, 'The reading anchor left the viewport during scrolled typing')
  const readingShiftPx = scrolledTyping.anchor.y - readingStart.anchor.y
  assert(Math.abs(readingShiftPx) <= scrollTolerancePx, 'The reading anchor shifted by ' + readingShiftPx + 'px during scrolled typing')

  const expanded = await checkEarlierHistory(page)

  // Also type immediately on switching.
  await page.evaluate(() => {
    window.stats.keys = []
    window.stats.timer = window.stats.start()
  })
  await switchComposer(page, pins[1])
  await page.keyboard.type(input, { delay: 9 })
  assert.equal(await box.inputValue(), input)
  await page.waitForFunction((n) => window.stats.keys.length === n, input.length)
  await page.waitForFunction((n) => window.stats.recent.length === n, switches + 2)
  const early = await page.evaluate(() => { clearInterval(window.stats.timer); return window.stats.keys })
  assert.deepEqual(errors, [])
  console.log({
    count, updates: result.updates, firstOpenMs: +result.recent[0].toFixed(1),
    mode: full ? 'full' : 'incremental', maxRowsPerRefresh,
    refreshClone: distribution(result.transfers.map((t) => t.ms)),
    switchToLatest: distribution(result.recent.slice(1)),
    keyToPostFrameTask: distribution(result.keys), keyAfterSwitch: distribution(early),
    scrollFrameGap: distribution(result.frames),
    scrollGapsOver25ms: result.frames.filter((ms) => ms > 25).length,
    mountedThread: { atLatest: mountedAtLatest, scrolled: mountedScrolled, expanded },
    keyWhileScrolled: distribution(scrolledTyping.keys),
    scrollDistance,
    readingShiftPx: +readingShiftPx.toFixed(1),
  })
}

// Start typing as soon as the destination input mounts, even before the first reply paints.
async function switchComposer(page, pin) {
  const box = page.locator('textarea[aria-label="Message"]')
  const previous = await box.elementHandle()
  await page.getByRole('button', { name: 'Pins', exact: true }).click()
  await page.locator('[role=tab][data-pin="' + pin + '"]').click()
  await previous.waitForElementState('hidden')
  await previous.dispose()
  await box.focus()
}

async function initialHistory(page) {
  const mounted = await page.evaluate(() => window.stats.mounted())
  assert.equal(mounted.rows, count + 1 > 480 ? 80 : count + 1, 'Unexpected initial transcript size')
  return mounted
}

// Check full access separately so a forced expansion never skews typing or switching timings.
async function checkEarlierHistory(page) {
  if (!await page.evaluate(() => window.stats.complete())) {
    const before = await page.evaluate(async () => {
      const s = window.stats
      // Leave the observer margin first, even if the wheel trial reached the top.
      s.scroll().scrollTop = s.scroll().scrollHeight
      await s.settle()
      s.scroll().scrollTop = 120
      return { anchor: s.readingAnchor(), rows: s.mounted().rows }
    })
    assert(before.anchor, 'Expected a visible message near the start of the loaded history')
    await page.waitForFunction((n) => window.stats.mounted().rows > n, before.rows)
    const after = await page.evaluate(async (item) => {
      await window.stats.settle()
      return window.stats.readingAnchor(item)
    }, before.anchor.item)
    assert(after && Math.abs(after.y - before.anchor.y) <= scrollTolerancePx, 'Prepending history moved the reader')
    if (!await page.evaluate(() => window.stats.complete())) {
      await page.getByRole('button', { name: /show all messages/i }).press('Enter')
      await page.waitForFunction(() => window.stats.complete())
    }
  }
  const expanded = await page.evaluate(() => window.stats.mounted())
  assert.equal(expanded.rows, count + 1)
  return expanded
}
