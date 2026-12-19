import { DropdownSelect, Input, Text } from '@orbit/design-system'
import { useState } from 'react'
import { defaultSchedule, isTime, minutesOf, parseSchedule, SCHEDULE_KEY } from '../shared/schedule'
import type { WeekHours, WorkSchedule } from '../shared/schedule'
import type { OrbitBridge } from '../shared/types'
import { SettingsError } from './HousekeepingPicker'
import { DayToggles } from './DayToggles'
import { SettingRow } from './SettingRow'
import styles from './Settings.module.css'
import { useSettingsChoice } from './state/useSettingsChoice'
import { coverage, hoursSummary } from './usage/format'
import { useWeekHours } from './usage/useWeekHours'

type Settings = OrbitBridge['settings']

export const SYSTEM_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone

/** Every IANA timezone the runtime knows, read once; underscores read as spaces. */
let zones: { value: string; label: string }[] | null = null
const zoneOptions = (current: string) => {
  zones ??= Intl.supportedValuesOf('timeZone').map((value) => ({ value, label: value.replace(/_/g, ' ') }))
  // A zone the list does not carry (an alias the system reports) still shows as chosen.
  return zones.some((z) => z.value === current) ? zones : [{ value: current, label: current.replace(/_/g, ' ') }, ...zones]
}

export const readSchedule = async (settings: Settings): Promise<WorkSchedule> => parseSchedule(await settings.get(SCHEDULE_KEY), SYSTEM_TZ)

/** Why a start and end cannot be saved, or null when they can. */
const timesProblem = (start: string, end: string) => {
  if (!isTime(start) || !isTime(end)) return 'Enter a start and an end time'
  return minutesOf(end) > minutesOf(start) ? null : 'End must be after start'
}

function AgentHours({ hours }: { hours: WeekHours }) {
  const { periods, totals, detail } = hoursSummary(hours)
  return (
    <>
      <div className={styles.row}>
        <Text variant="body-emphasis-sm">Agent hours</Text>
        <Text variant="body-sm" tone="primary" role="status">{periods}</Text>
      </div>
      <Text variant="body-sm" tone="secondary">{totals}{detail && ` · ${detail}`}</Text>
      <Text variant="body-sm" tone="secondary">
        Each ratio divides active agent hours by 40. Both periods include nights and weekends. The schedule above applies to shifts. {coverage}
      </Text>
    </>
  )
}

export function ScheduleSettings({ settings }: { settings: Settings }) {
  const { value: saved, write, error } = useSettingsChoice(settings, defaultSchedule(SYSTEM_TZ), readSchedule)
  // Times being edited that cannot be saved yet; null when what shows is what is saved.
  const [draft, setDraft] = useState<{ start: string; end: string } | null>(null)
  const week = useWeekHours()

  const save = (next: WorkSchedule) => write(next, [[SCHEDULE_KEY, JSON.stringify(next)]])

  const times = draft ?? { start: saved.start, end: saved.end }
  const problem = draft && timesProblem(draft.start, draft.end)

  const setTime = (field: 'start' | 'end', value: string) => {
    const next = { ...times, [field]: value }
    if (timesProblem(next.start, next.end)) {
      setDraft(next)
      return
    }
    setDraft(null)
    save({ ...saved, ...next })
  }

  return (
    <div role="group" aria-label="Schedule" className={styles.group}>
      <SettingRow label="Work days" hint="Night shift can start new items until your next workday begins. If you select no days, the cutoff is 12 hours after the scheduled or manual start.">
        <DayToggles label="Work days" days={saved.days} onChange={(days) => save({ ...saved, days })} />
      </SettingRow>
      <SettingRow label="Hours" hint="Enter a start and end on the same day.">
        <div className={styles.times}>
          <Input type="time" aria-label="Start" className={styles.time} value={times.start} onChange={(e) => setTime('start', e.target.value)} />
          <Text variant="body-sm" tone="tertiary">
            to
          </Text>
          <Input type="time" aria-label="End" className={styles.time} value={times.end} onChange={(e) => setTime('end', e.target.value)} />
        </div>
      </SettingRow>
      {problem && <SettingsError error={problem} />}
      <SettingRow label="Time zone" hint="Applies to both work hours and Night shift.">
        <DropdownSelect
          name="Time zone"
          options={zoneOptions(saved.timeZone)}
          value={saved.timeZone}
          onValueChange={(timeZone) => timeZone !== saved.timeZone && save({ ...saved, timeZone })}
          hierarchy="secondary"
        />
      </SettingRow>
      {week && <AgentHours hours={week} />}
      {error && <SettingsError error={error} />}
    </div>
  )
}
