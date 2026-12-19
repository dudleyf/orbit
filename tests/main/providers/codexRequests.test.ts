// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { APPROVAL_METHODS, ASK_METHODS, MCP_ELICITATION_METHOD, QUESTION_METHOD, requestKey } from '../../../src/main/providers/codex/requests'

describe('codex request identity', () => {
  it('keys a request by thread and item, and by approval when it has one', () => {
    expect(requestKey({ threadId: 't', itemId: 'i', turnId: 'x' })).toBe('t:i')
    expect(requestKey({ threadId: 't', itemId: 'i', approvalId: 'a' })).toBe('t:i:a')
  })

  it('uses the wire ID for MCP elicitations, which carry no item ID', () => {
    const params = { threadId: 't', turnId: null }
    expect(requestKey(params, MCP_ELICITATION_METHOD, 1)).toBe('t:elicitation:1')
    expect(requestKey(params, MCP_ELICITATION_METHOD, '1')).toBe('t:elicitation:"1"')
  })

  it('asks include approvals, questions and MCP elicitations', () => {
    expect([...ASK_METHODS].sort()).toEqual([...APPROVAL_METHODS, QUESTION_METHOD, MCP_ELICITATION_METHOD].sort())
    expect(ASK_METHODS.size).toBe(5)
  })
})
