import { Text } from '@orbit/design-system'
import { effortLabel, modelLabel } from '../../shared/models'
import type { ManagedConfig, ManagedDraft } from '../../shared/managedRuns'
import { PROVIDER_NAME } from '../../shared/providerNames'
import { MANAGED_DEFAULT_EFFORT, managedDaysLabel } from '../agents/ManagedScheduleFields'
import { folderName } from '../board/folders'
import styles from './ManagedScheduleCard.module.css'

export function scheduleLabel(config: Pick<ManagedConfig, 'time' | 'cadence' | 'days'>) {
  const { time } = config
  if (!time) return 'Manual runs only'
  const clock = new Date(`2000-01-01T${time}:00Z`).toLocaleTimeString(undefined, {
    hour: 'numeric', minute: '2-digit', timeZone: 'UTC',
  })
  return `${managedDaysLabel(config)} at ${clock}`
}

export function ManagedInstructions({ draft }: { draft: ManagedDraft }) {
  return (
    <section className={styles.instructions}>
      <Text variant="body-emphasis-sm" as="h3">Instructions · Revision {draft.revision}</Text>
      <Text variant="body-sm" tone="secondary" className={styles.instructionText}>{draft.definition.instructions}</Text>
    </section>
  )
}

export function ManagedScheduleReview({ draft, config, timeZone, showAgent = true }: {
  draft: ManagedDraft
  config: ManagedConfig
  timeZone: string
  showAgent?: boolean
}) {
  const model = modelLabel(config.model, config.provider)
  const localZone = config.time && new Intl.DateTimeFormat(undefined, { timeZone, timeZoneName: 'longGeneric' })
    .formatToParts().find(({ type }) => type === 'timeZoneName')?.value
  return (
    <>
      <dl className={styles.facts}>
        {showAgent && <><dt>Agent</dt><dd>{draft.definition.name}</dd></>}
        <dt>Schedule</dt><dd>{scheduleLabel(config)}
          {config.time && <span className={styles.exact}>{localZone ? `${localZone} (${timeZone})` : timeZone}</span>}
        </dd>
        <dt>Model</dt><dd>{PROVIDER_NAME[config.provider]} · {model}
          {model !== config.model && <code className={styles.exact}>{config.model}</code>}
        </dd>
        <dt>Reasoning effort</dt><dd>{config.effort == null ? MANAGED_DEFAULT_EFFORT : effortLabel(config.effort)}</dd>
        <dt>Project folder</dt><dd>{folderName(config.folder)}<span className={styles.exact}>{config.folder}</span></dd>
        <dt>Permissions</dt><dd>Auto</dd>
      </dl>
      <ManagedInstructions draft={draft} />
    </>
  )
}
