import { expect, it } from 'vitest'
import { ProgramStatus } from '../../src/main/programStatus'
import { listeners } from '../../src/main/previews'

it('holds separate program and child reports across arbitrary splits and clears only the requested subtree', () => {
  const stream = '\x1b]7501;state=working:id=tests:progress=60\x07\x1b]7501;state=blocked:id=tests/totals:msg=Um91bmQgdXA/\x1b\\'
  for (let split = 0; split <= stream.length; split++) {
    const status = new ProgramStatus()
    status.feed(stream.slice(0, split))
    status.feed(stream.slice(split))
    expect(status.list()).toEqual([{ state: 'working', text: 'tests · 60%' }, { state: 'blocked', text: 'tests/totals · Round up?' }])
    status.feed('\x1b]7501;state=idle\x07\x1b]7501;id=lint:state=done\x07')
    expect(status.list()).toHaveLength(3)
    status.feed('\x1b]7501;id=tests:state=clear\x07')
    expect(status.list()).toEqual([{ state: 'done', text: 'lint' }])
  }
})

it('drops transient work on a new prompt and ignores bogus progress and unknown states', () => {
  const s = new ProgramStatus()
  s.feed('\x1b]7501;state=working:progress=105\x07\x1b]7501;state=approve\x07')
  expect(s.list()).toEqual([{ state: 'working', text: 'Program' }])
  s.feed('\x1b]133;A\x07')
  expect(s.list()).toEqual([])
})

it('keeps local IPv4 and IPv6 listeners for owned processes only, excluding competing sockets', () => {
  const text = 'p42\ntIPv4\nn*:5173\nn127.0.0.1:1234\nn10.0.0.1:2222\ntIPv6\nn*:9000\np43\ntIPv4\nn*:1234\nn*:3000'
  expect(listeners(text, new Set([42]))).toEqual([{ pid: 42, address: '127.0.0.1:5173' }, { pid: 42, address: '[::1]:9000' }])
})
