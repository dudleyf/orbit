import { DropdownSelect, Text } from '@orbit/design-system'
import { isManagedCadence, type ManagedCadence, type ManagedModel, type ManagedTiming } from '../../shared/managedRuns'
import { effortLabel } from '../../shared/models'
import { DAY_SHORT } from '../../shared/schedule'
import { DayToggles } from '../DayToggles'

const CADENCES = [
  { value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Weekdays' }, { value: 'custom', label: 'Specific days' },
]

export function managedDaysLabel({ cadence, days }: Pick<ManagedTiming, 'cadence' | 'days'>) {
  if (cadence === 'custom') return days?.length ? days.map((day) => DAY_SHORT[day]).join(', ') : 'Choose days'
  return cadence === 'weekdays' ? 'Weekdays' : 'Every day'
}

export function managedDate(at: number, timeZone: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(at)
}

export function ManagedRepeat({ cadence, disabled, onChange }: {
  cadence: ManagedCadence
  disabled: boolean
  onChange(cadence: ManagedCadence): void
}) {
  return <DropdownSelect name="Repeat" options={CADENCES} hierarchy="secondary" value={cadence} disabled={disabled}
    onValueChange={(value) => { if (isManagedCadence(value)) onChange(value) }} />
}

export const MANAGED_DEFAULT_EFFORT = 'Provider default'
export const MANAGED_SESSION_CHANGE = 'Changing the folder, model, or reasoning effort starts a new session on the next run.'

export function ManagedEffort({ model, effort, disabled, onChange }: {
  model: ManagedModel
  effort: string | null
  disabled: boolean
  onChange(effort: string | null): void
}) {
  const options = [{ value: '', label: MANAGED_DEFAULT_EFFORT }, ...model.efforts.map((value) => ({ value, label: effortLabel(value) }))]
  if (effort !== null && !model.efforts.includes(effort))
    options.push({ value: effort, label: `${effortLabel(effort)} (unavailable)` })
  return <DropdownSelect name="Reasoning effort" options={options} hierarchy="secondary" value={effort ?? ''} disabled={disabled}
    onValueChange={(value) => onChange(value || null)} />
}

export function ManagedDays({ days, disabled, onChange }: {
  days: number[]
  disabled: boolean
  onChange(days: number[]): void
}) {
  return <>
    <DayToggles label="Schedule days" days={days} disabled={disabled} onChange={onChange} />
    {!days.length && <Text variant="body-sm" tone="secondary">Choose one or more days.</Text>}
  </>
}
