import { describe, expect, it } from 'vitest'
import { openDeliveryIndex, resumeCommand } from '../../src/shared/runs'
import type { NormalizedEvent } from '../../src/shared/types'

describe('resumeCommand', () => {
  it('builds the command per provider for a plain session id', () => {
    expect(resumeCommand({ provider: 'claude' }, '7f3c2a91-5d4e_4b8a')).toBe('claude --resume 7f3c2a91-5d4e_4b8a')
    expect(resumeCommand({ provider: 'codex' }, '019a7c42-8e11')).toBe('codex resume 019a7c42-8e11')
    expect(resumeCommand({ provider: 'gemini' }, '5e0c1a2b-9d3f-4e6a')).toBe('agy --resume 5e0c1a2b-9d3f-4e6a')
  })

  it('runs the program given in place of the one on the PATH, quoted when a shell would split or expand it', () => {
    expect(resumeCommand({ provider: 'codex' }, '019a7c42-8e11', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')).toBe(
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex resume 019a7c42-8e11',
    )
    expect(resumeCommand({ provider: 'codex' }, '019a7c42-8e11', '/My Apps/codex')).toBe("'/My Apps/codex' resume 019a7c42-8e11")
    expect(resumeCommand({ provider: 'codex' }, '019a7c42-8e11', '/tmp/$(whoami)/codex')).toBe("'/tmp/$(whoami)/codex' resume 019a7c42-8e11")
    expect(resumeCommand({ provider: 'codex' }, '019a7c42-8e11', "/tmp/it's/codex")).toBe("'/tmp/it'\\''s/codex' resume 019a7c42-8e11")
    expect(resumeCommand({ provider: 'codex' }, 'a b', '/opt/codex')).toBeNull()
  })

  it('builds no command for an id that is not a plain token', () => {
    for (const ref of ['', 'a b', 'abc;rm -rf ~', '$(whoami)', 'x\ny', '../etc', 'id`ls`']) {
      expect(resumeCommand({ provider: 'claude' }, ref)).toBeNull()
      expect(resumeCommand({ provider: 'gemini' }, ref)).toBeNull()
    }
  })
})

describe('openDeliveryIndex', () => {
  const user: NormalizedEvent = { type: 'message', role: 'user', text: 'Hi', final: true }
  const uncertain: NormalizedEvent = { type: 'delivery.uncertain', text: 'Hi' }
  it('is the latest uncertain delivery with nothing closing it after', () => {
    expect(openDeliveryIndex([user, uncertain])).toBe(1)
    expect(openDeliveryIndex([user, uncertain, { type: 'heartbeat' }])).toBe(1)
  })
  it('a resolution or a later user message closes it', () => {
    expect(openDeliveryIndex([user, uncertain, { type: 'delivery.resolved' }])).toBe(-1)
    expect(openDeliveryIndex([user, uncertain, user])).toBe(-1)
    expect(openDeliveryIndex([user])).toBe(-1)
  })
})
