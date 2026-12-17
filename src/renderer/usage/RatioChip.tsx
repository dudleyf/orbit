import { HoverTooltip, Text } from '@orbit/design-system'
import { Timer } from 'lucide-react'
import { memo } from 'react'
import type { WeekHours } from '../../shared/schedule'
import { coverage, hoursSummary } from './format'
import styles from './UsageCorner.module.css'

/** Active agent time as a share of a 40-hour workweek. */
export const RatioChip = memo(function RatioChip({ hours }: { hours: WeekHours }) {
  const { current, periods, totals, detail } = hoursSummary(hours)
  return (
    <HoverTooltip
      inline
      className={styles.item}
      aria-label={[periods, totals, detail].filter(Boolean).join('. ')}
      content={
        <>
          <div>{periods}</div>
          <div>{totals}</div>
          {detail && <div>{detail}</div>}
          <div>{coverage}</div>
        </>
      }
    >
      <Timer size={14} className={styles.mark} aria-hidden />
      <Text as="span" variant="body-emphasis-sm" tone="tertiary" className={styles.value} aria-hidden>
        {current}
      </Text>
    </HoverTooltip>
  )
})
