import { expect, it } from 'vitest'
import { delegationRoles, parseDelegation } from '../../src/shared/delegation'

it('keeps automatic delegation opt-in with cross-provider execution available by default', () => {
  const settings = parseDelegation(null)
  expect(settings).toMatchObject({ strategy: 'off', crossProvider: true })
  for (const lead of ['claude-opus-5-5', 'gpt-6.2-astra', 'gpt-6.3-astra']) {
    expect(delegationRoles(settings, lead)).toEqual(['lead', 'execute', 'review'])
  }
  for (const id of ['claude-sonnet-5-5', 'gpt-6.2-sol']) expect(delegationRoles(settings, id)).toEqual(['execute'])
  for (const id of ['gpt-6.1-terra', 'claude-haiku-5-5', 'claude-fable-5-2', 'future-model', 'constructor']) {
    expect(delegationRoles(settings, id)).toEqual([])
  }
})

it('never expands an explicit allowlist on discovery, empty settings or corrupt input', () => {
  const saved = { strategy: 'balanced', crossProvider: false, roles: { custom: ['execute', 'invalid'], other: [] } }
  expect(parseDelegation(JSON.stringify(saved))).toEqual({ ...saved, roles: { custom: ['execute'], other: [] } })
  for (const raw of ['broken', '{}', '{"strategy":"economy"}', 'null']) {
    expect(parseDelegation(raw)).toEqual({ strategy: 'off', crossProvider: false, roles: {} })
  }
})
