// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { appendFile, link, mkdir, mkdtemp, open, opendir, readFile, readdir, realpath, rename, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyTransfer } from '../../../src/main/sessionTools/transfer'

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const fs = await importOriginal()
  return { ...fs, open: vi.fn(fs.open), opendir: vi.fn(fs.opendir) }
})

let temp: string
let root: string
let destination: string
const copy = (paths: readonly string[]) => copyTransfer(root, paths, destination)

beforeEach(async () => {
  temp = await mkdtemp(join(await realpath(tmpdir()), 'orbit-transfer-'))
  root = join(temp, 'source')
  destination = join(temp, 'destination')
  await mkdir(root)
  await mkdir(destination)
})

afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})

describe('copyTransfer', () => {
  it('returns an empty list for no selections', async () => {
    expect(await copy([])).toEqual([])
    expect(await readdir(destination)).toEqual([])
  })

  it('copies only selected files and complete subtrees with their relative paths and bytes', async () => {
    await mkdir(join(root, 'output/nested/empty'), { recursive: true })
    await mkdir(join(root, 'notes'))
    const binary = Buffer.from([0x00, 0xff, 0x98])
    await writeFile(join(root, 'output/nested/café.bin'), binary)
    await writeFile(join(root, 'output/empty.txt'), '')
    await writeFile(join(root, 'notes/one.txt'), 'one')
    await writeFile(join(root, 'notes/two.txt'), 'two')
    await writeFile(join(root, 'notes/private.txt'), 'omitted')

    expect(await copy(['notes/one.txt', 'output', 'notes/two.txt'])).toEqual([
      'notes/one.txt',
      'notes/two.txt',
      'output/empty.txt',
      'output/nested/café.bin',
    ])
    expect(await readFile(join(destination, 'output/nested/café.bin'))).toEqual(binary)
    expect(await stat(join(destination, 'output/nested/empty')).then((item) => item.isDirectory())).toBe(true)
    expect(await stat(join(destination, 'output/empty.txt')).then((item) => item.size)).toBe(0)
    expect(await readdir(join(destination, 'notes'))).toEqual(['one.txt', 'two.txt'])
  })

  it.each(['', '.', '..', '../secret', '/absolute', 'a/../b', 'a//b', 'a/', 'a\\b', 'C:drive', 'a\u0000b', 'a\u202eb'])(
    'rejects unsafe path %j',
    async (path) => {
      await expect(copy([path])).rejects.toThrow(/unsafe transfer name/i)
      expect(await readdir(destination)).toEqual([])
    },
  )

  it('rejects Darwin’s volume and inode lookup namespace at the filesystem root', async () => {
    await expect(copyTransfer('/', ['.vol/123/456'], destination)).rejects.toThrow(/unsafe transfer path/i)
  })

  it('rejects unsafe names found during a recursive copy', async () => {
    await mkdir(join(root, 'output'))
    await writeFile(join(root, 'output', 'line\nbreak'), 'no')
    await expect(copy(['output'])).rejects.toThrow(/unsafe transfer name/i)
  })

  it.each(['.GiT/config', '.GitHub/Workflows/build.yml', 'nested/.Env.local', '.ſsh/config'])(
    'rejects protected selection %j',
    async (path) => {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), 'protected')
      await expect(copy([path])).rejects.toThrow(/protected transfer path/i)
    },
  )

  it('rejects protected files in a requested subtree', async () => {
    await mkdir(join(root, 'output'))
    await writeFile(join(root, 'output/.npmrc'), 'protected')
    await expect(copy(['output'])).rejects.toThrow(/protected transfer path/i)
  })

  it('rejects both leaf and intermediate symlinks even when the target is inside the root', async () => {
    await mkdir(join(root, 'data'))
    await writeFile(join(root, 'data/file'), 'bytes')
    await symlink('data/file', join(root, 'link'))
    await symlink('data', join(root, 'directory-link'))
    await expect(copy(['link'])).rejects.toThrow(/symlink/i)
    await expect(copy(['directory-link/file'])).rejects.toThrow(/symlink/i)
    expect(await readdir(destination)).toEqual([])
  })

  it('rejects a hardlink even if its other name is outside the root', async () => {
    await writeFile(join(temp, 'external'), 'external')
    await link(join(temp, 'external'), join(root, 'hardlink'))
    await expect(copy(['hardlink'])).rejects.toThrow(/hard-linked/i)
    expect(await readdir(destination)).toEqual([])
  })

  it('rejects a FIFO without waiting for a writer', async () => {
    execFileSync('/usr/bin/mkfifo', [join(root, 'pipe')])
    await expect(copy(['pipe'])).rejects.toThrow(/regular file/i)
    expect(await readdir(destination)).toEqual([])
  })

  it.each([
    ['output/a', 'output/a'],
    ['output/a', 'output/A'],
    ['output/café', 'output/cafe\u0301'],
    ['output', 'output/a'],
    ['output/a', 'output'],
  ])('rejects the collision between %j and %j', async (first, second) => {
    await mkdir(join(root, 'output'))
    await writeFile(join(root, 'output/a'), 'a')
    await writeFile(join(root, 'output/café'), 'café')
    await expect(copy([first, second])).rejects.toThrow(/collision/i)
  })

  it('bounds the entries collected from a large subtree, including empty directories', async () => {
    await mkdir(join(root, 'output'))
    await Promise.all(Array.from({ length: 256 }, (_, index) => mkdir(join(root, 'output', String(index)))))
    await expect(copy(['output'])).rejects.toThrow(/256 entries/i)
    expect(await readdir(join(destination, 'output'))).toEqual([])
  })

  it('rejects a path beyond the depth limit', async () => {
    const path = Array<string>(33).fill('deep').join('/')
    await mkdir(join(root, path), { recursive: true })
    await expect(copy([path])).rejects.toThrow(/32 path components/i)
  })

  it('rejects a file over 20 MiB before creating its destination file', async () => {
    const source = join(root, 'large')
    await writeFile(source, '')
    await truncate(source, 20 * 1024 * 1024 + 1)
    await expect(copy(['large'])).rejects.toThrow(/file exceeds 20971520 bytes/i)
    expect(await readdir(destination)).toEqual([])
  })

  it('rejects a batch over 100 MiB before copying the file that would take it over', async () => {
    const names = ['one', 'two', 'three', 'four', 'five', 'six']
    for (const name of names) {
      await writeFile(join(root, name), '')
      await truncate(join(root, name), name === 'six' ? 1 : 20 * 1024 * 1024)
    }
    // Keep real size checks and exclusive creates. Count the sparse files' zero-filled chunks
    // without queueing thousands of disk reads and writes for this limit check.
    const originalOpen = vi.mocked(open).getMockImplementation()!
    let written = 0
    vi.mocked(open).mockImplementation(async (path, flags, mode) => {
      const handle = await originalOpen(path, flags, mode)
      if (flags === 'wx') {
        handle.writeFile = async (chunk) => {
          if (!Buffer.isBuffer(chunk)) throw new Error('Expected a transfer buffer')
          written += chunk.length
        }
      } else if (dirname(String(path)) === root) {
        Object.assign(handle, {
          read: async (buffer: Buffer, offset: number, length: number) => ({
            bytesRead: length, buffer: buffer.fill(0, offset, offset + length),
          }),
        })
      }
      return handle
    })
    try {
      await expect(copy(names)).rejects.toThrow(/104857600 total bytes/i)
    } finally {
      vi.mocked(open).mockImplementation(originalOpen)
    }
    expect(written).toBe(100 * 1024 * 1024)
    expect((await readdir(destination)).sort()).toEqual(names.slice(0, 5).sort())
  })

  it('bounds the read itself and rejects a file that grows after its size check', async () => {
    const source = join(root, 'growing')
    await writeFile(source, 'abc')
    const originalOpen = vi.mocked(open).getMockImplementation()!
    vi.mocked(open).mockImplementation(async (path, flags, mode) => {
      if (path === join(destination, 'growing')) await appendFile(source, 'appended')
      return originalOpen(path, flags, mode)
    })
    try {
      await expect(copy(['growing'])).rejects.toThrow(/file changed/i)
      expect(await readFile(join(destination, 'growing'), 'utf8')).toBe('abc')
    } finally {
      vi.mocked(open).mockImplementation(originalOpen)
    }
  })

  it('rejects an intermediate symlink inserted immediately before the file is opened', async () => {
    const directory = join(root, 'selected')
    const external = join(temp, 'external')
    await mkdir(directory)
    await mkdir(external)
    await writeFile(join(directory, 'file'), 'selected')
    await writeFile(join(external, 'file'), 'external')
    const originalOpen = vi.mocked(open).getMockImplementation()!
    vi.mocked(open).mockImplementation(async (path, flags, mode) => {
      if (path === join(directory, 'file')) {
        await rename(directory, join(temp, 'parked'))
        await symlink(external, directory)
      }
      return originalOpen(path, flags, mode)
    })
    try {
      await expect(copy(['selected/file'])).rejects.toThrow(/symlink/i)
      expect(await readdir(join(destination, 'selected'))).toEqual([])
    } finally {
      vi.mocked(open).mockImplementation(originalOpen)
    }
  })

  it('rejects a directory stream redirected to a symlink even when the original path is restored', async () => {
    const directory = join(root, 'output')
    const external = join(temp, 'external')
    const parked = join(temp, 'parked')
    await mkdir(directory)
    await mkdir(external)
    await writeFile(join(external, 'private'), 'external')
    const originalOpendir = vi.mocked(opendir).getMockImplementation()!
    const read = vi.fn()
    vi.mocked(opendir).mockImplementationOnce(async (path, options) => {
      await rename(directory, parked)
      await symlink(external, directory)
      try {
        const dir = await originalOpendir(path, options)
        vi.spyOn(dir, 'read').mockImplementation(read)
        return dir
      } finally {
        await rm(directory)
        await rename(parked, directory)
      }
    })

    await expect(copy(['output'])).rejects.toThrow(/source directory changed/i)
    expect(read).not.toHaveBeenCalled()
    expect(await readdir(join(destination, 'output'))).toEqual([])
  })
})
