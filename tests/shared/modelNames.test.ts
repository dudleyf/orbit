// Model names as people say them (modelNames.ts): what approves a side session's model, and what start_side_session's
// model argument accepts. Invented catalogs only.
import { describe, expect, it } from 'vitest'
import { modelMentions, resolveModelName } from '../../src/shared/modelNames'
import { newestTopModel, setDiscovered } from '../../src/shared/models'

const codex = (id: string, current?: false) => ({ id, provider: 'codex' as const, label: id.replace(/^gpt-(\S+?)-(\w+)$/, (_, v, f) => `GPT-${v} ${f[0].toUpperCase()}${f.slice(1)}`), ...(current === false ? { current } : {}) })
const named = (text: string) => modelMentions(text).map((m) => m.model?.id ?? m.question)

describe('modelMentions', () => {
  it('reads a bare family as its newest model and a versioned name as that exact model', () => {
    setDiscovered({ codex: [codex('gpt-6.3-astra'), codex('gpt-6.2-astra', false), codex('gpt-6.2-sol')] })
    expect(named('send this to astra')).toEqual(['gpt-6.3-astra'])
    expect(named('open it in an astra 6.2 session')).toEqual(['gpt-6.2-astra'])
    expect(named('Start a GPT-6.2 Astra child')).toEqual(['gpt-6.2-astra'])
    expect(named('use gpt-6.2-astra, then sol')).toEqual(['gpt-6.2-astra', 'gpt-6.2-sol'])
    expect(named('Have Opus review it')).toEqual(['claude-opus-5-5'])
    expect(named('claude-opus-5-5 please')).toEqual(['claude-opus-5-5'])
    expect(named('try Gemini 4 Hydrogen')).toEqual(['gemini-4-hydrogen'])
  })

  it('reads a provider alone as its newest top model', () => {
    expect(named('hand it to codex')).toEqual(['gpt-6.2-sol'])
    expect(named('ask claude')).toEqual(['claude-opus-5-5'])
    expect(named('ask gemini')).toEqual(['gemini-4-hydrogen'])
    // A provider word before a versioned name is part of it.
    expect(named('start a Codex GPT-6.2 Astra child')).toEqual(['gpt-6.2-astra'])
    expect(named('codex 6.2 astra, codex')).toEqual(['gpt-6.2-astra', 'gpt-6.2-sol'])
    setDiscovered({ codex: [codex('gpt-6.3-astra'), codex('gpt-6.2-sol')] })
    expect(newestTopModel('codex')?.id).toBe('gpt-6.3-astra')
    expect(named('hand it to codex')).toEqual(['gpt-6.3-astra'])
  })

  it('asks about a version Orbit does not list, but treats a bare count as no version', () => {
    expect(named('use astra 6.4')).toEqual(['Orbit lists no Astra 6.4: ask the user whether GPT-6.2 Astra, the newest Astra, will do.'])
    expect(named('start 2 astra children')).toEqual(['gpt-6.2-astra'])
    expect(named('give astra 2 tasks')).toEqual(['gpt-6.2-astra'])
  })

  it('ignores names inside paths, links and addresses', () => {
    expect(named('look at ~/code/astra-site and https://example.com/opus')).toEqual([])
  })
})

describe('resolveModelName', () => {
  it('accepts an id, a family or a provider, on the given provider', () => {
    setDiscovered({ codex: [codex('gpt-6.3-astra'), codex('gpt-6.2-sol')] })
    expect(resolveModelName('gpt-6.2-sol').id).toBe('gpt-6.2-sol')
    expect(resolveModelName('astra').id).toBe('gpt-6.3-astra')
    expect(resolveModelName('Astra', 'codex').id).toBe('gpt-6.3-astra')
    expect(resolveModelName('codex', 'codex').id).toBe('gpt-6.3-astra')
    expect(resolveModelName('opus').id).toBe('claude-opus-5-5')
  })

  it('refuses or asks in one sentence when it names no single model', () => {
    expect(() => resolveModelName('claude-opus-5-5', 'codex')).toThrow('claude-opus-5-5 is not a codex model Orbit knows')
    expect(() => resolveModelName('astra 7.1')).toThrow('Orbit lists no Astra 7.1: ask the user whether GPT-6.2 Astra')
    expect(() => resolveModelName('sol or astra')).toThrow('names more than one model')
    expect(() => resolveModelName('gpt 6.2')).toThrow('could be GPT-6.2 Sol or GPT-6.2 Astra: ask the user which one')
  })
})
