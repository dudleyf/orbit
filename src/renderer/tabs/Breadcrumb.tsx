import { Button, Text } from '@orbit/design-system'
import { ChevronRight } from 'lucide-react'
import { Fragment } from 'react'
import styles from './Breadcrumb.module.css'

/** One level of a breadcrumb: its name, as written, and a way there (the last level, the one on screen, needs none). */
export interface Crumb {
  label: string
  onOpen?(): void
}

/**
 * Where the view on screen sits, beside the back and forward buttons: each level above it is a way there, and the last,
 * the one on screen, is plain text. Names show as written (not title-cased), and a long one is cut short with its whole
 * name in its tooltip.
 */
export function Breadcrumb({ levels }: { levels: readonly Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className={styles.crumbs}>
      {levels.map(({ label, onOpen }, i) => (
        <Fragment key={i}>
          {i > 0 && <ChevronRight size={12} aria-hidden className={styles.separator} />}
          {i === levels.length - 1 ? (
            <Text variant="body-sm" tone="tertiary" as="span" aria-current="page" title={label} className={styles.current}>
              {label}
            </Text>
          ) : (
            <Button hierarchy="link" size="xs" title={label} className={styles.link} onClick={onOpen}>
              {label}
            </Button>
          )}
        </Fragment>
      ))}
    </nav>
  )
}
