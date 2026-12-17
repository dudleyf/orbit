// @vitest-environment node
import { mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Clipboard } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clipboardImage, lastScreenshot } from '../../src/main/screenshots'
import { IMAGE_TOO_LARGE, MAX_IMAGE_BYTES } from '../../src/shared/attachments'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readdir: vi.fn(fs.readdir), lstat: vi.fn(fs.lstat), open: vi.fn(fs.open) }
})

it('reads only the PNG on click, and refuses a clipboard that changed to text or an oversized image', async () => {
  const getType = vi.fn(async () => new Blob(['image']))
  const item = { types: ['text/plain'], getType }
  const clipboard = { read: async () => [item] } as unknown as Clipboard
  await expect(clipboardImage(clipboard)).rejects.toThrow('no longer')
  expect(getType).not.toHaveBeenCalled()
  item.types.push('image/png')
  expect(Buffer.from(await clipboardImage(clipboard)).toString()).toBe('image')
  expect(getType).toHaveBeenCalledWith('image/png')
  getType.mockResolvedValue(new Blob([new Uint8Array(MAX_IMAGE_BYTES + 1)]))
  await expect(clipboardImage(clipboard)).rejects.toThrow(IMAGE_TOO_LARGE)
})

let folder: string
const save = (name: string, time: number) => {
  const path = join(folder, name)
  writeFileSync(path, name)
  utimesSync(path, time, time)
}
const choose = vi.fn(async (): Promise<string | null> => folder)
const capture = async () => {
  const bytes = await lastScreenshot(folder, choose)
  return bytes && Buffer.from(bytes).toString()
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orbit-shots-'))
})
afterEach(() => {
  vi.clearAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

it('finds the last capture on demand without a time limit and ignores unrelated files and links', async () => {
  save('photo.png', 1)
  symlinkSync(join(folder, 'photo.png'), join(folder, 'Screenshot 2026-12-15 at 12.00.00 PM.png'))
  await expect(capture()).rejects.toThrow('No screenshots')
  const first = 'Screenshot 2026-12-13 at 11.59.00 PM.png'
  const last = 'Screenshot 2026-12-14 at 00.03.58.png'
  save(first, 1)
  expect(await capture()).toBe(first)
  save(last, 2)
  save(first, 1)
  expect(await capture()).toBe(last)
})

it('uses absolute timestamps when the clock goes back, including numbered duplicates', async () => {
  const last = 'Screenshot 2026-11-01 at 1.05.00 AM (2).png'
  save(last, Date.parse('2026-11-01T01:05:00-05:00') / 1000)
  save('Screenshot 2026-11-01 at 01.55.00.png', Date.parse('2026-11-01T01:55:00-04:00') / 1000)
  expect(await capture()).toBe(last)
})

it('compares capture times across a time zone change that rolls back the date', async () => {
  const last = 'Screenshot 2026-11-01 at 11.20.00 PM.png'
  save('Screenshot 2026-11-02 at 12.10.00 AM.png', Date.parse('2026-11-02T00:10:00-04:00') / 1000)
  save(last, Date.parse('2026-11-01T23:20:00-05:00') / 1000)
  expect(await capture()).toBe(last)
})

it('reports an oversized last capture without attaching an earlier one', async () => {
  save('Screenshot 2026-12-14 at 11.00.00.png', 1)
  writeFileSync(join(folder, 'Screenshot 2026-12-14 at 11.01.00.png'), Buffer.alloc(MAX_IMAGE_BYTES + 1))
  await expect(capture()).rejects.toThrow(IMAGE_TOO_LARGE)
})

const denied = { code: 'EPERM', syscall: 'scandir' }

it('retries the Desktop once after selection and only checks screenshot names', async () => {
  save('photo.png', 3)
  save('Screenshot 2026-12-14 at 11.00.00.png', 1)
  const latest = 'Screenshot 2026-12-14 at 11.01.00.png'
  save(latest, 2)
  vi.mocked(readdir).mockRejectedValueOnce(denied)
  expect(await capture()).toBe(latest)
  expect(choose).toHaveBeenCalledTimes(1)
  expect(vi.mocked(readdir).mock.calls.map(([path]) => path)).toEqual([folder, folder])
  expect(lstat).toHaveBeenCalledTimes(2)
  expect(open).toHaveBeenCalledTimes(1)
})

it('stops on cancel and never scans a different folder', async () => {
  vi.mocked(readdir).mockRejectedValueOnce(denied)
  choose.mockResolvedValueOnce(null)
  expect(await capture()).toBeNull()
  vi.mocked(readdir).mockRejectedValueOnce(denied)
  choose.mockResolvedValueOnce(tmpdir())
  await expect(capture()).rejects.toThrow('Choose your Desktop')
  expect(vi.mocked(readdir).mock.calls.map(([path]) => path)).toEqual([folder, folder])
})

it('offers a manual attachment if the Desktop stays blocked without prompting twice', async () => {
  vi.mocked(readdir).mockRejectedValueOnce({ code: 'EACCES', syscall: 'scandir' }).mockRejectedValueOnce(denied)
  await expect(capture()).rejects.toThrow('list your Desktop. Use Attach files')
  expect(choose).toHaveBeenCalledTimes(1)
})

it('does not ask for Desktop access or attach an older image on a file denial', async () => {
  save('Screenshot 2026-12-14 at 11.00.00.png', 1)
  save('Screenshot 2026-12-14 at 11.01.00.png', 2)
  vi.mocked(lstat).mockRejectedValueOnce({ code: 'EPERM', syscall: 'lstat' })
  await expect(capture()).rejects.toThrow('read a screenshot')
  expect(open).not.toHaveBeenCalled()
  vi.mocked(open).mockRejectedValueOnce({ code: 'EACCES' })
  await expect(capture()).rejects.toThrow('read a screenshot')
  expect(open).toHaveBeenCalledTimes(1)
  expect(choose).not.toHaveBeenCalled()
})

it('accepts another path to the same Desktop but only lists the original path', async () => {
  const latest = 'Screenshot 2026-12-14 at 11.01.00.png'
  save(latest, 1)
  const alias = join(folder, 'alias')
  symlinkSync(folder, alias)
  vi.mocked(readdir).mockRejectedValueOnce(denied)
  choose.mockResolvedValueOnce(alias)
  expect(await capture()).toBe(latest)
  expect(vi.mocked(readdir).mock.calls.map(([path]) => path)).toEqual([folder, folder])
})

it('does not fall back to another screenshot if a listed file becomes a directory', async () => {
  save('Screenshot 2026-12-14 at 11.00.00.png', 1)
  save('Screenshot 2026-12-14 at 11.01.00.png', 2)
  vi.mocked(lstat).mockResolvedValueOnce(await lstat(folder, { bigint: true }))
  await expect(capture()).rejects.toThrow('no longer available')
  expect(open).not.toHaveBeenCalled()
})
