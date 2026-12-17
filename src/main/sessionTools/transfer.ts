import { constants, type BigIntStats } from 'node:fs'
import { mkdir, open, opendir, stat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { isProtected } from '../protectedPaths'

const MAX_ENTRIES = 256
const MAX_DEPTH = 32
const MAX_NAME_BYTES = 255
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_BYTES = 100 * 1024 * 1024
const CHUNK_BYTES = 64 * 1024

// Darwin's O_NOFOLLOW_ANY rejects symlinks in every path component. Node only exposes O_NOFOLLOW (the leaf).
const O_NOFOLLOW_ANY = 0x20000000
const SOURCE_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | O_NOFOLLOW_ANY

// Disallow path separators, control and invisible characters, and lossy UTF-8 decoding of directory entries.
const UNSAFE_NAME = /[/\\:\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\uFFFD]/u
const foldedName = (name: string): string => name.normalize('NFKC').toUpperCase().toLowerCase()

interface Segment {
  name: string
  folded: string
}

function checkedName(name: string): Segment {
  const folded = foldedName(name)
  if (!folded || folded === '.' || folded === '..' || UNSAFE_NAME.test(name) || UNSAFE_NAME.test(folded) || Buffer.byteLength(name) > MAX_NAME_BYTES) {
    throw new Error(`Unsafe transfer name ${JSON.stringify(name)}`)
  }
  return { name, folded }
}

async function openSource(path: string): Promise<FileHandle> {
  try {
    return await open(path, SOURCE_FLAGS)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ELOOP') throw new Error(`Symlink in transfer path: ${path}`, { cause: err })
    throw err
  }
}

interface SourceDirectory {
  handle: FileHandle
  info: BigIntStats
  parent?: SourceDirectory
}

function sameTimes(before: BigIntStats, after: BigIntStats): boolean {
  return before.ctimeNs === after.ctimeNs && before.mtimeNs === after.mtimeNs
}

async function checkDirectories(directory: SourceDirectory): Promise<void> {
  for (let at: SourceDirectory | undefined = directory; at; at = at.parent) {
    if (!sameTimes(at.info, await at.handle.stat({ bigint: true }))) {
      throw new Error('Source directory changed during transfer')
    }
  }
}

async function directoryNames(path: string, source: SourceDirectory, remaining: number): Promise<string[]> {
  // Node cannot open a directory stream from our checked fd. Keep all ancestors open and check their change times
  // before reading the stream. A rename to a symlink and back still changes the held directory or its parent.
  const dir = await opendir(path, { bufferSize: 16 })
  try {
    await checkDirectories(source)
    const names: string[] = []
    for (let entry = await dir.read(); entry; entry = await dir.read()) {
      if (names.length === remaining) throw new Error(`Transfer exceeds ${MAX_ENTRIES} entries`)
      names.push(entry.name)
    }
    await checkDirectories(source)
    return names.sort()
  } finally {
    await dir.close()
  }
}

async function copyFileBytes(source: FileHandle, info: BigIntStats, target: string, buffer: Buffer): Promise<void> {
  const file = await open(target, 'wx', 0o600)
  try {
    const size = Number(info.size)
    // Stop at the checked size even when the file grows. Check metadata again before accepting the copy.
    for (let offset = 0; offset < size; ) {
      const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, size - offset), offset)
      if (!bytesRead) throw new Error('Source file shrank during transfer')
      await file.writeFile(buffer.subarray(0, bytesRead))
      offset += bytesRead
    }
    const after = await source.stat({ bigint: true })
    if (after.nlink !== 1n || after.size !== info.size || !sameTimes(info, after)) {
      throw new Error('Source file changed during transfer')
    }
  } finally {
    await file.close()
  }
}

/** Copy selected files and subtrees into an existing trusted, empty destination. The caller discards it on error. */
export async function copyTransfer(root: string, paths: readonly string[], destination: string): Promise<string[]> {
  if (!paths.length) return []
  if (paths.length > MAX_ENTRIES) throw new Error(`Transfer exceeds ${MAX_ENTRIES} entries`)
  if (process.platform !== 'darwin') throw new Error('Safe file transfer requires macOS')

  const selections = paths.map((path) => {
    if (path.length > MAX_DEPTH * (MAX_NAME_BYTES + 1)) throw new Error('Transfer path is too long')
    const [first = '', ...rest] = path.split('/')
    if (rest.length >= MAX_DEPTH) throw new Error(`Transfer exceeds ${MAX_DEPTH} path components`)
    return { first: checkedName(first), rest: rest.map(checkedName) }
  })
  const destinationInfo = await stat(destination, { bigint: true })
  const seen = new Map<string, { relative: string; selected: boolean }>()
  const copied: string[] = []
  const buffer = Buffer.alloc(CHUNK_BYTES)
  let totalBytes = 0n

  async function visit(parent: SourceDirectory, prefix: Segment[], segment: Segment, rest: Segment[]): Promise<void> {
    if (prefix.length === MAX_DEPTH) throw new Error(`Transfer exceeds ${MAX_DEPTH} path components`)
    const segments = [...prefix, segment]
    const folded = segments.map((part) => part.folded)
    const relative = segments.map((part) => part.name).join('/')
    // Darwin interprets this root-level namespace as a lookup by volume and inode.
    if (root === '/' && folded[0] === '.vol') throw new Error(`Unsafe transfer path: ${relative}`)
    if (isProtected(folded)) throw new Error(`Protected transfer path: ${relative}`)

    const key = folded.join('/')
    const [next, ...remaining] = rest
    const selected = next === undefined
    const existing = seen.get(key)
    if (existing && (existing.relative !== relative || existing.selected || selected)) {
      throw new Error(`Transfer path collision: ${relative}`)
    }
    if (!existing) {
      if (seen.size === MAX_ENTRIES) throw new Error(`Transfer exceeds ${MAX_ENTRIES} entries`)
      seen.set(key, { relative, selected })
    }

    const source = join(root, relative)
    const target = join(destination, relative)
    const handle = await openSource(source)
    try {
      const info = await handle.stat({ bigint: true })
      await checkDirectories(parent)
      if (info.isDirectory()) {
        if (info.dev === destinationInfo.dev && info.ino === destinationInfo.ino) {
          throw new Error('Transfer source includes its destination')
        }
        if (!existing) await mkdir(target, { mode: 0o700 })
        const directory = { handle, info, parent }
        if (next) {
          await visit(directory, segments, next, remaining)
        } else {
          const children = await directoryNames(source, directory, MAX_ENTRIES - seen.size)
          for (const child of children) await visit(directory, segments, checkedName(child), [])
        }
        return
      }

      if (!selected || !info.isFile()) throw new Error(`Transfer path requires a directory or regular file: ${relative}`)
      if (info.nlink !== 1n) throw new Error(`Hard-linked transfer file: ${relative}`)
      if (info.size > MAX_FILE_BYTES) throw new Error(`Transfer file exceeds ${MAX_FILE_BYTES} bytes: ${relative}`)
      totalBytes += info.size
      if (totalBytes > MAX_TOTAL_BYTES) throw new Error(`Transfer exceeds ${MAX_TOTAL_BYTES} total bytes`)
      await copyFileBytes(handle, info, target, buffer)
      copied.push(relative)
    } finally {
      await handle.close()
    }
  }

  const handle = await openSource(root)
  try {
    const info = await handle.stat({ bigint: true })
    if (!info.isDirectory()) throw new Error('Transfer root must be a directory')
    for (const { first, rest } of selections) await visit({ handle, info }, [], first, rest)
    return copied.sort()
  } finally {
    await handle.close()
  }
}
