import { describe, expect, it } from 'vitest'
import { blockedFolders, guardedFolderOf, guardedPath } from '../../src/shared/folderAccess'

const HOME = '/Users/example'

describe('blockedFolders', () => {
  it.each([
    ['a shell listing (ls, Claude Bash or Codex exec)', 'ls: /Users/example/Documents/contracts: Operation not permitted', ['~/Documents']],
    ['a Node EPERM (Claude Read, Gemini read_file)', "EPERM: operation not permitted, open '/Users/example/Desktop/notes.txt'", ['~/Desktop']],
    ['a folder itself', 'find: /Users/example/Downloads: Operation not permitted', ['~/Downloads']],
    ['iCloud Drive is not named', 'cat: /Users/example/Library/Mobile Documents/com~apple~CloudDocs/plan.md: Operation not permitted', []],
    ['a path written from ~', 'zsh: ~/Documents/x: operation not permitted', ['~/Documents']],
    // Codex keeps a command's output as a JSON string inside its output text: escaped newlines still split lines.
    [
      'Codex’s nested JSON output',
      '{"exit_code":1,"output":"total 0\\nls: /Users/example/Desktop: Operation not permitted\\nls: /Users/example/Documents: Operation not permitted\\n"}',
      ['~/Desktop', '~/Documents'],
    ],
  ])('finds %s', (_what, output, expected) => {
    expect(blockedFolders([output], HOME)).toEqual(expected)
  })

  it('names each folder once', () => {
    const output = 'ls: /Users/example/Documents/a: Operation not permitted\nls: /Users/example/Documents/b: Operation not permitted'
    expect(blockedFolders([output], HOME)).toEqual(['~/Documents'])
  })

  it.each([
    ['EPERM on a folder macOS does not let Chad allow', 'rm: /System/Library/x: Operation not permitted'],
    ['EPERM in a project folder', 'chmod: /Users/example/code/app/run.sh: Operation not permitted'],
    ['a folder that only starts like a guarded one', 'ls: /Users/example/Documents-old/x: Operation not permitted'],
    ['another user’s Documents', 'ls: /Users/sam/Documents: Operation not permitted'],
    ['a guarded path read fine, with EPERM elsewhere on another line', 'read /Users/example/Documents/a.txt\nrm: /System/x: Operation not permitted'],
    ['the phrase alone', 'Operation not permitted'],
    ['a volume under /Volumes (macOS asks for it, but Orbit does not name it)', 'ls: /Volumes/Backup Drive/photos: Operation not permitted'],
    ['a guarded path with no EPERM', 'ls: /Users/example/Documents/x: No such file or directory'],
  ])('is none for %s', (_what, output) => {
    expect(blockedFolders([output], HOME)).toEqual([])
  })

  it('names each folder once across several outputs, in the order found; none for no outputs', () => {
    const outputs = ['ls: /Users/example/Documents: Operation not permitted', 'ls: /Users/example/Documents/x: Operation not permitted', 'ls: /Users/example/Desktop: Operation not permitted']
    expect(blockedFolders(outputs, HOME)).toEqual(['~/Documents', '~/Desktop'])
    expect(blockedFolders([], HOME)).toEqual([])
  })

  it('reads each home’s paths, not another’s', () => {
    const output = 'ls: /Users/sam/Desktop: Operation not permitted'
    expect(blockedFolders([output], HOME)).toEqual([])
    expect(blockedFolders([output], '/Users/sam')).toEqual(['~/Desktop'])
    expect(blockedFolders([output], HOME)).toEqual([])
  })

  it('reads a long output without a block quickly (a line is read once, from its start)', () => {
    const long = `${'x'.repeat(200_000)}\n${'y '.repeat(100_000)}`
    const started = performance.now()
    expect(blockedFolders([long], HOME)).toEqual([])
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe('guardedPath', () => {
  it('is the folder each shown name stands for under home', () => {
    expect(guardedPath('~/Documents', HOME)).toBe('/Users/example/Documents')
    expect(guardedPath('~/Downloads', HOME)).toBe('/Users/example/Downloads')
  })
})

describe('guardedFolderOf', () => {
  it.each([
    ['/Users/example/Documents', '~/Documents'],
    ['/Users/example/Documents/code/orbit', '~/Documents'],
    ['/Users/example/Desktop', '~/Desktop'],
    ['/Users/example/Desktop/notes/today', '~/Desktop'],
    ['/Users/example/Downloads/file.zip', '~/Downloads'],
    ['/Users/example/documents/code', '~/Documents'],
  ])('names the guarded folder %s is in: %s', (path, name) => {
    expect(guardedFolderOf(path, HOME)).toBe(name)
  })

  it.each(['/Users/example/Documents-other', '/Users/example/Documents-other/app', '/Users/example/work/app', '/Users/example', '/tmp/Documents', '/tmp', '/Users/sam/Documents/app'])(
    'names none for %s',
    (path) => {
      expect(guardedFolderOf(path, HOME)).toBeNull()
    },
  )

  it.each([
    ['/Users/example/./Documents/app', '~/Documents'],
    ['/Users/example/x/../Documents/app', '~/Documents'],
    ['/Users/example//Documents//app', '~/Documents'],
    ['/Users/example/Desktop/../Downloads/', '~/Downloads'],
    ['/Users/example/x/../../example/Desktop', '~/Desktop'],
  ])('reads %s written out plainly: %s', (path, name) => {
    expect(guardedFolderOf(path, HOME)).toBe(name)
  })

  it.each(['/Users/example/Documents/../work', '/Users/example/Documents/..', '/Users/example/./Documents-other'])('names none for %s written out plainly', (path) => {
    expect(guardedFolderOf(path, HOME)).toBeNull()
  })

  it('reads under the home it is given', () => {
    expect(guardedFolderOf('/Users/sam/Documents/app', '/Users/sam')).toBe('~/Documents')
  })
})
