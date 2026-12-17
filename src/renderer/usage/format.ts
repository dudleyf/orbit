import type { TextTone } from '@orbit/design-system'
import { formatHours, type WeekHours } from '../../shared/schedule'
import { formatAgo, formatTime } from '../../shared/status'
import type { UsageSeverity, UsageWindow } from '../../shared/usage'

const DAY_MS = 86_400_000

/** The tone a used percent takes at each severity: as the text around it, then warning from 75%, critical from 90%. */
export const SEVERITY_TONE: Record<UsageSeverity, TextTone> = {
  normal: 'secondary',
  warning: 'system-warning',
  critical: 'system-destructive',
}

/**
 * A moment within the week either side of `now` by its weekday and time ("Tue 4:00 PM"); one further off by its date
 * and time ("Dec 31, 4:00 PM"). For usage resets.
 */
export function formatMoment(at: number, now: number): string {
  const d = new Date(at)
  const day =
    Math.abs(at - now) < 6 * DAY_MS
      ? d.toLocaleDateString('en-US', { weekday: 'short' })
      : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })},`
  return `${day} ${formatTime(d)}`
}

/**
 * A usage window's words: its label ("Weekly"), how much is used ("64% used"), and when it resets ("resets Tue 4:00
 * PM"), null when no reset is known or the one given does not parse.
 */
export function windowParts(w: UsageWindow, now: number): { label: string; used: string; reset: string | null } {
  const reset = w.resetsAt ? Date.parse(w.resetsAt) : NaN
  return {
    label: w.label,
    used: `${Math.round(w.percentUsed)}% used`,
    reset: Number.isNaN(reset) ? null : `resets ${formatMoment(reset, now)}`,
  }
}

/** A usage window as one line: "Weekly · 64% used · resets Tue 4:00 PM", without the reset when none is known. */
export function windowLine(w: UsageWindow, now: number): string {
  const { label, used, reset } = windowParts(w, now)
  return [label, used, ...(reset ? [reset] : [])].join(' · ')
}

/** Why the last usage check failed, said under the windows an earlier check read. */
export const failedLine = (error: string): string => `Last check failed: ${error}`

/** When usage was last read: "Checked 2m ago", "Checked just now". */
export function checkedLine(checkedAt: string, now: number): string {
  const ago = formatAgo(checkedAt, now)
  return `Checked ${ago === 'Just now' || ago === 'Yesterday' ? ago.toLowerCase() : ago}`
}

const BASELINE_MS = 40 * 3_600_000

function formatRatio(agentMs: number, partial?: boolean) {
  if (partial && !agentMs) return 'n/a*'
  return `${(agentMs / BASELINE_MS).toFixed(2)}×${partial ? '*' : ''}`
}

function comparison({ agentMs, previousAgentMs, partial, previousPartial }: WeekHours) {
  if (partial || previousPartial) return '* Some execution records are incomplete.'
  if (!previousAgentMs) return null
  const percent = Math.round((agentMs - previousAgentMs) * 1000 / previousAgentMs) / 10
  return `${percent > 0 ? '+' : ''}${percent.toFixed(1)}% vs previous 7 days`
}

/** The same comparison in the usage tooltip, its accessible name and Schedule. */
export function hoursSummary(h: WeekHours) {
  const current = formatRatio(h.agentMs, h.partial)
  const previous = formatRatio(h.previousAgentMs, h.previousPartial)
  return {
    current,
    periods: `Last 7 days ${current} · Previous 7 days ${previous}`,
    totals: `Agents ${formatHours(h.agentMs)} · Human baseline ${formatHours(BASELINE_MS)}`,
    detail: comparison(h),
  }
}

export const coverage = 'Outside Orbit, only recorded Claude and Codex work is included. Some waits may be missing.'
