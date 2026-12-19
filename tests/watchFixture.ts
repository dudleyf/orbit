import { statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Observe a real fixture under the folder Orbit subscribes to. Take the baseline synchronously,
 * so the first write (including appending to an existing file) cannot race watch startup.
 */
export function watchFixture(relativePath: string) {
  return (dir: string, onChange: () => void) => {
    const file = join(dir, relativePath)
    const read = () => statSync(file, { throwIfNoEntry: false })
    let previous = read()
    const timer = setInterval(() => {
      const current = read()
      if (previous?.size === current?.size && previous?.mtimeMs === current?.mtimeMs) return
      previous = current
      onChange()
    }, 20)
    return { close: () => clearInterval(timer) }
  }
}
