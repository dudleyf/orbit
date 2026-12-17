import { lstat, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Clipboard } from 'electron'
import { IMAGE_TOO_LARGE, MAX_IMAGE_BYTES } from '../shared/attachments'
import { readImageFile } from './localImages'
import { mapLimited } from './skills/common'

/** Only materialize the PNG when the user clicks, and never fall through to another clipboard format. */
export async function clipboardImage(clipboard: Clipboard): Promise<ArrayBuffer> {
  const item = (await clipboard.read()).find((item) => item.types.includes('image/png'))
  if (!item) throw new Error('The clipboard no longer contains an image.')
  const image = await item.getType('image/png')
  if (image.size > MAX_IMAGE_BYTES) throw new Error(IMAGE_TOO_LARGE)
  return image.arrayBuffer()
}

// macOS's default screenshot name with either clock format and an optional duplicate number.
const screenshot = /^Screenshot \d{4}-\d\d-\d\d at \d{1,2}\.\d\d\.\d\d(?:\s[AP]M)?(?: \(\d+\))?\.png$/i

const accessDenied = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException)?.code
  return code === 'EPERM' || code === 'EACCES'
}

/** A denied listing is distinct from a readable Desktop with no screenshots. */
async function listDesktop(desktop: string) {
  try {
    return await readdir(desktop, { withFileTypes: true })
  } catch (err) {
    if (accessDenied(err) && (err as NodeJS.ErrnoException).syscall === 'scandir') return null
    throw err
  }
}

/** Called only by Paste last screenshot. The renderer never supplies a path. */
export async function lastScreenshot(desktop: string, chooseDesktop: () => Promise<string | null>): Promise<ArrayBuffer | null> {
  try {
    let files = await listDesktop(desktop)
    if (!files) {
      const folder = await chooseDesktop()
      if (!folder) return null
      if (folder !== desktop) {
        // The Data volume can give the same Desktop two different canonical paths.
        const [picked, expected] = await Promise.all([stat(folder), stat(desktop)])
        if (picked.dev !== expected.dev || picked.ino !== expected.ino) {
          throw new Error('Choose your Desktop folder to paste the last screenshot.')
        }
      }
      // Retry only the fixed Desktop path, never a different folder from the picker.
      files = await listDesktop(desktop)
      if (!files) throw new Error('Orbit still can’t list your Desktop. Use Attach files to choose the screenshot.')
    }
    const shots = files.filter((entry) => entry.isFile() && screenshot.test(entry.name))
    if (!shots.length) throw new Error('No screenshots found on your Desktop.')

    // Clock changes can reverse even the dates in the names. Use creation time for edited shots
    // and the earlier modification time for shots copied back to the Desktop.
    const captures = await mapLimited(shots, 8, async ({ name }) => {
      const path = join(desktop, name)
      const file = await lstat(path)
      if (!file.isFile()) throw new Error('That screenshot is no longer available.')
      return { path, size: file.size, time: Math.min(file.birthtimeMs || file.mtimeMs, file.mtimeMs) }
    })
    const last = captures.reduce((a, b) => a.time >= b.time ? a : b)
    if (last.size > MAX_IMAGE_BYTES) throw new Error(IMAGE_TOO_LARGE)
    const data = await readImageFile(last.path, MAX_IMAGE_BYTES)
    if (!data || data.length !== last.size || !data.length) throw new Error('The screenshot changed while reading it. Try again.')
    return Uint8Array.from(data).buffer
  } catch (err) {
    if (accessDenied(err)) throw new Error('Orbit can’t read a screenshot on your Desktop. Use Attach files to choose it.')
    if ((err as NodeJS.ErrnoException)?.code) throw new Error('Could not read the last screenshot on your Desktop.')
    throw err
  }
}
