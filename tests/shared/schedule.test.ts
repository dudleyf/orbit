import { afterEach, describe, expect, it } from 'vitest'
import {
  SCHEDULE_KEY,
  defaultSchedule,
  formatHours,
  nextWorkdayStart,
  parseSchedule,
  previousWorkdayStart,
  type WorkSchedule,
} from '../../src/shared/schedule'

const HOUR = 3_600_000
const at = (iso: string) => Date.parse(iso)

const originalTz = process.env.TZ
afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ
  else process.env.TZ = originalTz
})

const la: WorkSchedule = { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', timeZone: 'America/Los_Angeles' }
const tokyo: WorkSchedule = { ...la, timeZone: 'Asia/Tokyo' }

describe('defaultSchedule', () => {
  it('is Monday to Friday, 09:00 to 17:00, in the given timezone', () => {
    expect(defaultSchedule('America/Los_Angeles')).toEqual(la)
  })

  it('uses the system timezone when none is given', () => {
    expect(defaultSchedule().timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
  })

  it('is stored under the schedule setting key', () => {
    expect(SCHEDULE_KEY).toBe('schedule')
  })
})

describe('parseSchedule', () => {
  it('falls back to the default for a missing or unparseable value', () => {
    expect(parseSchedule(null, 'America/Los_Angeles')).toEqual(la)
    expect(parseSchedule('{bad', 'America/Los_Angeles')).toEqual(la)
    expect(parseSchedule('"text"', 'America/Los_Angeles')).toEqual(la)
    expect(parseSchedule('null', 'America/Los_Angeles')).toEqual(la)
  })

  it('reads a valid schedule as stored', () => {
    const stored = { days: [0, 6], start: '07:30', end: '12:15', timeZone: 'Asia/Tokyo' }
    expect(parseSchedule(JSON.stringify(stored), 'America/Los_Angeles')).toEqual(stored)
  })

  it('keeps the valid fields and defaults each invalid one', () => {
    const raw = JSON.stringify({ days: [2, 4], start: '9am', end: '16:00', timeZone: 'Mars/Olympus' })
    expect(parseSchedule(raw, 'Europe/London')).toEqual({
      days: [2, 4],
      start: '09:00',
      end: '16:00',
      timeZone: 'Europe/London',
    })
  })

  it('rejects days outside 0 to 6 and sorts and dedupes the rest', () => {
    expect(parseSchedule(JSON.stringify({ days: [5, 1, 1, 3] }), 'UTC').days).toEqual([1, 3, 5])
    expect(parseSchedule(JSON.stringify({ days: [1, 7] }), 'UTC').days).toEqual([1, 2, 3, 4, 5])
    expect(parseSchedule(JSON.stringify({ days: [1.5] }), 'UTC').days).toEqual([1, 2, 3, 4, 5])
  })

  it('keeps an empty work week, which means no scheduled hours', () => {
    expect(parseSchedule(JSON.stringify({ days: [] }), 'UTC').days).toEqual([])
  })

  it('defaults both times when the end is not after the start', () => {
    const s = parseSchedule(JSON.stringify({ start: '18:00', end: '08:00' }), 'UTC')
    expect([s.start, s.end]).toEqual(['09:00', '17:00'])
  })
})

describe('nextWorkdayStart', () => {
  // Thursday 2026-12-10 in Los Angeles; 09:00 PST is 17:00Z.
  it('is today\'s start on a work day before it', () => {
    expect(nextWorkdayStart(la, at('2026-12-10T16:00:00Z'))).toBe(at('2026-12-10T17:00:00Z'))
  })

  it('is the next work day\'s start from the start itself or after it', () => {
    expect(nextWorkdayStart(la, at('2026-12-10T17:00:00Z'))).toBe(at('2026-12-11T17:00:00Z'))
    expect(nextWorkdayStart(la, at('2026-12-10T18:00:00Z'))).toBe(at('2026-12-11T17:00:00Z'))
  })

  it('skips the weekend: from Friday after the start, Saturday or Sunday, it is Monday', () => {
    expect(nextWorkdayStart(la, at('2026-12-11T18:00:00Z'))).toBe(at('2026-12-14T17:00:00Z'))
    expect(nextWorkdayStart(la, at('2026-12-12T16:00:00Z'))).toBe(at('2026-12-14T17:00:00Z'))
    expect(nextWorkdayStart(la, at('2026-12-13T20:00:00Z'))).toBe(at('2026-12-14T17:00:00Z'))
  })

  it('is a week on when the only work day is today and its start has passed', () => {
    expect(nextWorkdayStart({ ...la, days: [4] }, at('2026-12-10T18:00:00Z'))).toBe(at('2026-12-17T17:00:00Z'))
  })

  it('is null with no work days', () => {
    expect(nextWorkdayStart({ ...la, days: [] }, at('2026-12-10T16:00:00Z'))).toBeNull()
  })

  it('reads the day and the start in the schedule\'s timezone, not the system\'s', () => {
    process.env.TZ = 'Asia/Kolkata'
    // The same instant is Thursday 08:00 in Los Angeles and Friday 01:00 in Tokyo; Friday is the only work day.
    const from = at('2026-12-10T16:00:00Z')
    expect(nextWorkdayStart({ ...la, days: [5] }, from)).toBe(at('2026-12-11T17:00:00Z'))
    expect(nextWorkdayStart({ ...tokyo, days: [5] }, from)).toBe(at('2026-12-11T00:00:00Z'))
    // Thursday 09:00 has not come in Los Angeles; in Tokyo it is already Friday, before its 09:00.
    expect(nextWorkdayStart(la, from)).toBe(at('2026-12-10T17:00:00Z'))
    expect(nextWorkdayStart(tokyo, from)).toBe(at('2026-12-11T00:00:00Z'))
  })

  it('places the start by local time across the DST changes', () => {
    // Friday 2026-03-06 18:00 PST to Monday 2026-03-09 09:00 PDT (16:00Z).
    expect(nextWorkdayStart(la, at('2026-03-07T02:00:00Z'))).toBe(at('2026-03-09T16:00:00Z'))
    // Friday 2026-10-30 18:00 PDT to Monday 2026-11-02 09:00 PST (17:00Z).
    expect(nextWorkdayStart(la, at('2026-10-31T01:00:00Z'))).toBe(at('2026-11-02T17:00:00Z'))
  })

  it('a start the clock skips (02:30 on the spring change) comes at the change, 03:00 PDT', () => {
    expect(nextWorkdayStart({ ...la, days: [0], start: '02:30' }, at('2026-03-07T20:00:00Z'))).toBe(at('2026-03-08T10:00:00Z'))
  })
})

describe('previousWorkdayStart', () => {
  // Every day at 01:00 in Chicago (CST, UTC-6 in December): 01:00 on Thursday 2026-12-10 is 07:00Z.
  const night: WorkSchedule = { days: [0, 1, 2, 3, 4, 5, 6], start: '01:00', end: '23:59', timeZone: 'America/Chicago' }

  it("is today's start once it has come, the start itself included", () => {
    expect(previousWorkdayStart(night, at('2026-12-10T09:00:00Z'))).toBe(at('2026-12-10T07:00:00Z'))
    expect(previousWorkdayStart(night, at('2026-12-10T07:00:00Z'))).toBe(at('2026-12-10T07:00:00Z'))
  })

  it("is the day before's start before today's has come", () => {
    // 00:30 local on Thursday.
    expect(previousWorkdayStart(night, at('2026-12-10T06:30:00Z'))).toBe(at('2026-12-09T07:00:00Z'))
  })

  it('skips days that are not work days, back as far as a week', () => {
    // Monday to Friday 09:00 in Los Angeles; from Sunday it is Friday's.
    expect(previousWorkdayStart(la, at('2026-12-13T20:00:00Z'))).toBe(at('2026-12-11T17:00:00Z'))
    // The only work day is today, before its start: last week's.
    expect(previousWorkdayStart({ ...la, days: [4] }, at('2026-12-10T16:00:00Z'))).toBe(at('2026-12-03T17:00:00Z'))
  })

  it('is null with no work days', () => {
    expect(previousWorkdayStart({ ...night, days: [] }, at('2026-12-10T09:00:00Z'))).toBeNull()
  })

  it('places the start by local time across the DST changes', () => {
    // Monday 2026-03-09 08:00 PDT (15:00Z) looks back to Friday 2026-03-06 09:00 PST (17:00Z).
    expect(previousWorkdayStart(la, at('2026-03-09T15:00:00Z'))).toBe(at('2026-03-06T17:00:00Z'))
  })
})

describe('formatHours', () => {
  it('keeps fractional hours visible', () => {
    expect(formatHours(61 * HOUR)).toBe('61h')
    expect(formatHours(HOUR)).toBe('1h')
    expect(formatHours(2.4 * HOUR)).toBe('2h 24m')
  })

  it('shows minutes under an hour', () => {
    expect(formatHours(45 * 60_000)).toBe('45m')
    expect(formatHours(0)).toBe('0m')
  })

  it('never shows 60m: just under an hour rounds up to 1h', () => {
    expect(formatHours(59.8 * 60_000)).toBe('1h')
  })
})
