import { Button } from '@orbit/design-system'
import styles from './SetupPage.module.css'

export function SetupActions({ busy, onContinue, onBack }: { busy: boolean; onContinue(): void; onBack(): void }) {
  return (
    <div className={styles.actions}>
      <Button hierarchy="secondary" size="sm" disabled={busy} onClick={onBack}>
        Back
      </Button>
      <Button hierarchy="primary" size="sm" disabled={busy} onClick={onContinue}>
        Continue
      </Button>
    </div>
  )
}
