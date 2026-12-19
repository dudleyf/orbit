import { watch } from 'node:fs'
import { expect, vi } from 'vitest'
import { watchFixture } from './watchFixture'

// Import before the module under test so the spy sees its subscription.
// Keep the native subscription and Orbit's actual listener. Drive the notification from a real
// file change too, since macOS may queue folder events for longer than the entire test.
vi.mock('node:fs', async (actual) => {
  const fs = await actual<typeof import('node:fs')>()
  return { ...fs, watch: vi.fn(fs.watch) }
})

export function observeFixture(dir: string, relativePath: string, recursive = false) {
  const spy = vi.mocked(watch)
  const index = spy.mock.calls.findIndex(([path]) => path === dir)
  expect(spy).toHaveBeenCalledWith(dir, recursive ? { recursive, persistent: false } : { persistent: false }, expect.any(Function))
  const result = spy.mock.results[index]!
  if (result.type !== 'return') throw new Error('Expected an open folder watcher', { cause: result.value })
  const folder = result.value
  const fixture = watchFixture(relativePath)(dir, () => folder.emit('change', 'rename', relativePath))
  folder.once('close', fixture.close)
  folder.once('error', fixture.close)
}
