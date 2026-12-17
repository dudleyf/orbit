// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { ReadDenied, readProfile } from '../../../src/main/plugins/profiles'

const args = { fields: ['key', 'label'], owner: 'me', limit: 20 }
const first = { operation: 'records', args }
const create = () => readProfile({
  records: { paged: true, variants: [args, { ...args, owner: 'team' }] },
  record: { variants: [{ key: 'one' }] },
})

describe('host-owned read profiles', () => {
  it.each([
    null, {}, { ...first, profile: { signed: true } }, { ...first, proof: 'forged' },
    { ...first, operation: 'update' }, { ...first, operation: 'constructor' }, { ...first, operation: '__proto__' },
    { ...first, args: { ...args, fields: ['key', 'label', 'email'] } },
    { ...first, args: { ...args, fields: ['label', 'key'] } },
    { ...first, args: { ...args, fields: Object.assign([...args.fields], { secret: true }) } },
    { ...first, args: { ...args, owner: 'other' } }, { ...first, args: { ...args, limit: 21 } },
    { ...first, args: { ...args, payload: 'run this' } }, { ...first, args: Object.create(args) },
    { ...first, args: { ...args, cursor: 'private' } },
    { operation: 'record', args: { key: 'one', cursor: 'private' } },
  ])('denies unsigned guest rules, changed selectors and extra arguments %#', input => {
    expect(() => create().request(input)).toThrow(ReadDenied)
  })

  it('conceals provider cursors, binds each continuation to one caller and query, rejects replay and provider loops', () => {
    const caller = create()
    const { cursor } = caller.request(first).next('private')
    expect(cursor).toBeTruthy()
    expect(cursor).not.toContain('private')
    const page = { ...first, args: { ...args, cursor } }
    expect(() => create().request(page)).toThrow(ReadDenied)
    expect(() => caller.request({ ...page, args: { ...page.args, owner: 'team' } })).toThrow(ReadDenied)
    const second = caller.request(page)
    expect(second.args.cursor).toBe('private')
    expect(() => caller.request(page)).toThrow(ReadDenied)
    expect(() => second.next('private')).toThrow()
    const later = second.next('later')
    caller.clear()
    expect(() => caller.request({ ...first, args: { ...args, ...later } })).toThrow(ReadDenied)
  })
})
