import { isRecord } from './guards'

/** Work days (0 = Sunday to 6 = Saturday), one daily start and end time as "HH:MM", and the IANA timezone they are in. */
export interface WorkSchedule {
  days: number[]
  start: string
  end: string
  timeZone: string
}

/** The setting key the schedule is stored under, as JSON. */
export const SCHEDULE_KEY = 'schedule'

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

/** Monday to Friday, 09:00 to 17:00, in the given timezone or else the system's. */
export function defaultSchedule(timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone): WorkSchedule {
  return { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', timeZone }
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

/** Whether a value is a 24-hour "HH:MM" time. */
export const isTime = (v: unknown): v is string => typeof v === 'string' && TIME.test(v)

/** Minutes past midnight of an "HH:MM" time. */
export const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))

function isTimeZone(v: unknown): v is string {
  if (typeof v !== 'string' || v === '') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v })
    return true
  } catch {
    return false
  }
}

/** Short day names, 0 = Sunday. */
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/** Days as 0 (Sunday) to 6 (Saturday). */
export function isDays(v: unknown): v is number[] {
  return Array.isArray(v) && v.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)
}

/**
 * The stored schedule, read field by field: a missing or unparseable value gives the default in `systemTz` (the
 * system's timezone unless given), and each invalid field (days outside 0 to 6, a time that is not "HH:MM", an unknown
 * timezone) falls back to its default while the valid ones are kept. An end that is not after the start resets both
 * times. Days come back sorted and deduped.
 */
export function parseSchedule(raw: string | null, systemTz?: string): WorkSchedule {
  const fallback = defaultSchedule(systemTz)
  let v: unknown
  try {
    v = raw === null ? null : JSON.parse(raw)
  } catch {
    return fallback
  }
  if (!isRecord(v)) return fallback
  const days = isDays(v.days) ? [...new Set(v.days)].sort((a, b) => a - b) : fallback.days
  let start = isTime(v.start) ? v.start : fallback.start
  let end = isTime(v.end) ? v.end : fallback.end
  if (minutesOf(end) <= minutesOf(start)) [start, end] = [fallback.start, fallback.end]
  return { days, start, end, timeZone: isTimeZone(v.timeZone) ? v.timeZone : fallback.timeZone }
}

const formatters = new Map<string, Intl.DateTimeFormat>()

/** One cached formatter per timezone that spells out the local date and 24-hour time. */
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    })
    formatters.set(timeZone, f)
  }
  return f
}

/** The local wall-clock reading of instant `ms` in `timeZone`, written as if it were a UTC instant. */
function wallAsUtc(ms: number, timeZone: string): number {
  const parts: Record<string, number> = {}
  for (const p of formatterFor(timeZone).formatToParts(ms)) if (p.type !== 'literal') parts[p.type] = Number(p.value)
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour! % 24, parts.minute!, parts.second!)
}

/** The local calendar day of instant `ms` in `timeZone`, as whole days since the epoch (UTC midnight of that date). */
const localDay = (ms: number, timeZone: string) => Math.floor(wallAsUtc(ms, timeZone) / DAY_MS)

/**
 * The instant at which the clock in `timeZone` reads `minutes` past midnight on local day `day`. The offset is taken
 * twice so a reading on the far side of a DST change uses the offset in force there. A reading the clock never shows
 * (it falls in a spring-forward gap, such as 02:30 when 02:00 jumps to 03:00) resolves forward to the first instant
 * after the gap, the change itself (03:00 under the new offset).
 */
function zonedInstant(day: number, minutes: number, timeZone: string): number {
  const wall = day * DAY_MS + minutes * MINUTE_MS
  const offsetAt = (ms: number) => wallAsUtc(ms, timeZone) - ms
  const first = offsetAt(wall)
  const second = offsetAt(wall - first)
  const instant = wall - second
  if (wallAsUtc(instant, timeZone) === wall || first === second) return instant
  // In the gap: the change lies between the instants the two offsets give. The clock reads past `wall` from the change
  // on and before the gap until it, so the change is the first second whose reading is not before `wall`.
  let before = (wall - Math.max(first, second)) / 1000
  let after = (wall - Math.min(first, second)) / 1000
  while (after - before > 1) {
    const mid = Math.floor((before + after) / 2)
    if (wallAsUtc(mid * 1000, timeZone) >= wall) after = mid
    else before = mid
  }
  return after * 1000
}

/**
 * The next scheduled workday start after `from`: the start time on the soonest work day, in the schedule's timezone,
 * that is later than `from` (today's when it has not come yet). Null when the schedule has no work days, so the caller
 * asks for a time instead. Placed by local wall-clock time, so it holds across DST changes.
 */
export function nextWorkdayStart(schedule: WorkSchedule, from: number): number | null {
  if (schedule.days.length === 0) return null
  const today = localDay(from, schedule.timeZone)
  for (let offset = 0; offset <= 7; offset++) {
    const day = today + offset
    if (!schedule.days.includes(new Date(day * DAY_MS).getUTCDay())) continue
    const start = zonedInstant(day, minutesOf(schedule.start), schedule.timeZone)
    if (start > from) return start
  }
  return null
}

/**
 * The latest scheduled start at or before `at`: the start time on the latest work day whose start has come, in the
 * schedule's timezone (today's once it has). Null when the schedule has no work days. Placed by local wall-clock time
 * like nextWorkdayStart, so it holds across DST changes. Night shift reads its slot with it (the start that is due).
 */
export function previousWorkdayStart(schedule: WorkSchedule, at: number): number | null {
  if (schedule.days.length === 0) return null
  const today = localDay(at, schedule.timeZone)
  for (let offset = 0; offset <= 7; offset++) {
    const day = today - offset
    if (!schedule.days.includes(new Date(day * DAY_MS).getUTCDay())) continue
    const start = zonedInstant(day, minutesOf(schedule.start), schedule.timeZone)
    if (start <= at) return start
  }
  return null
}

/** Active execution in adjacent seven-day windows ending at the same reading. */
export interface WeekHours {
  agentMs: number
  previousAgentMs: number
  partial?: boolean
  previousPartial?: boolean
}

/** A duration to the nearest minute. */
export function formatHours(ms: number): string {
  const minutes = Math.round(Math.max(0, ms) / MINUTE_MS)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h` + (minutes % 60 ? ` ${minutes % 60}m` : '')
}
