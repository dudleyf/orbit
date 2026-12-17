import { describe, expect, it } from 'vitest'
import { hoursSummary, windowLine, windowParts } from '../../src/renderer/usage/format'
import type { UsageWindow } from '../../src/shared/usage'

const HOUR = 3_600_000
const NOW = Date.now()

/** Three days on at 4:00 PM, named by its weekday. */
const reset = new Date(NOW)
reset.setDate(reset.getDate() + 3)
reset.setHours(16, 0, 0, 0)
const WEEKDAY = reset.toLocaleDateString('en-US', { weekday: 'short' })

const window = (resetsAt: string | null): UsageWindow => ({ label: 'Weekly', kind: 'weekly', percentUsed: 64.4, resetsAt })

describe('usage format', () => {
  it('windowParts gives the label, the rounded percent used, and the reset', () => {
    expect(windowParts(window(reset.toISOString()), NOW)).toEqual({ label: 'Weekly', used: '64% used', reset: `resets ${WEEKDAY} 4:00 PM` })
  })

  it('windowParts has no reset when none is known or the one given does not parse', () => {
    expect(windowParts(window(null), NOW).reset).toBeNull()
    expect(windowParts(window('soon'), NOW).reset).toBeNull()
  })

  it('windowLine joins the parts, leaving out a missing reset', () => {
    expect(windowLine(window(reset.toISOString()), NOW)).toBe(`Weekly · 64% used · resets ${WEEKDAY} 4:00 PM`)
    expect(windowLine(window('soon'), NOW)).toBe('Weekly · 64% used')
  })

  it('uses a fixed 40-hour baseline and raw hours to calculate change', () => {
    expect(hoursSummary({ agentMs: 40 * HOUR, previousAgentMs: 0 }).current).toBe('1.00×')
    expect(hoursSummary({ agentMs: HOUR, previousAgentMs: HOUR / 2 }).detail).toBe('+100.0% vs previous 7 days')
    expect(hoursSummary({ agentMs: 0, previousAgentMs: HOUR }).detail).toBe('-100.0% vs previous 7 days')
  })

  it('shows a recorded zero for the previous period without dividing by zero', () => {
    const summary = hoursSummary({ agentMs: HOUR, previousAgentMs: 0 })
    expect(summary.periods).toContain('Previous 7 days 0.00×')
    expect(summary.detail).toBeNull()
    const missing = hoursSummary({ agentMs: HOUR, previousAgentMs: 0, previousPartial: true })
    expect(missing.periods).toContain('Previous 7 days n/a*')
    expect(missing.detail).not.toContain('%')
  })
})
