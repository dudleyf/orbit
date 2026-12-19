import * as Dialog from '@radix-ui/react-dialog'
import { Button, Text } from '@orbit/design-system'
import { CalendarClock, Play, Settings2, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { errorMessage } from '../../shared/errors'
import type { ManagedAction, ManagedBridge, ManagedConversation, ManagedDraft, ManagedRequest } from '../../shared/managedRuns'
import { ARCHIVE_AGENT_EFFECT, MANAGED_AGENTS_LABEL } from '../../shared/portableAgents'
import type { OrbitBridge } from '../../shared/types'
import { useManagedState } from '../agents/useManagedState'
import { DialogPortal } from '../DialogPortal'
import dialog from '../dialog.module.css'
import { useAction } from '../state/useAction'
import { ManagedScheduleEditor } from './ManagedScheduleEditor'
import { managedDate } from '../agents/ManagedScheduleFields'
import { ManagedInstructions, ManagedScheduleReview, scheduleLabel } from './ManagedScheduleReview'
import styles from './ManagedScheduleCard.module.css'

const REQUESTS: Record<ManagedAction, { action: string; effect: string }> = {
  revise: { action: 'Revise instructions', effect: 'Save the new instructions as the next revision.' },
  rename: { action: 'Rename agent', effect: 'Save the new name as the next revision.' },
  archive: { action: 'Archive agent', effect: ARCHIVE_AGENT_EFFECT },
  detach: { action: 'Detach session', effect: 'Pause scheduling and leave the conversation running. The next check will start a fresh session.' },
  configure: { action: 'Approve configuration', effect: 'Save these settings and approve this revision. The schedule will be paused.' },
  approve: { action: 'Approve revision', effect: 'Approve these instructions. The schedule will be paused.' },
  enable: { action: 'Enable schedule', effect: 'Orbit will run this revision while the app is open, with one catch-up per scheduled day.' },
  pause: { action: 'Pause schedule', effect: 'Pause future scheduled runs. You can still run this agent manually.' },
  run_now: { action: 'Run now', effect: 'Start a run using the approved instructions and settings below.' },
}

function reviewCopy(request: ManagedRequest) {
  if (request.replace) return {
    action: 'Replace schedule',
    effect: request.action === 'configure'
      ? 'Approve the first agent’s instructions and settings, enable its schedule and pause the second schedule.'
      : 'Enable the first schedule and pause the second in one step.',
  }
  if (request.action === 'configure' && request.enable)
    return { action: 'Approve and enable', effect: 'Approve these instructions and settings and enable scheduled runs.' }
  const copy = REQUESTS[request.action]
  if (!request.proposed) return copy
  return { ...copy, effect: copy.effect + (request.enable ? ' The schedule will stay active.' : ' Scheduled runs will stay off.') }
}

function RequestReview({ request }: { request: ManagedRequest }) {
  const { draft, proposed, config, timeZone, replace } = request
  const next = proposed ?? draft
  return (
    <>
      {proposed && <Text className={styles.identity} variant="body-sm">Editing {draft.definition.name} · Revision {draft.revision}</Text>}
      {config ? <ManagedScheduleReview draft={next} config={config} timeZone={timeZone} /> : (
        <>
          <Text className={styles.identity} variant="body-emphasis-sm">{next.definition.name}</Text>
          <ManagedInstructions draft={next} />
        </>
      )}
      {replace && <>
        <Text variant="body-emphasis-sm" as="h3">Pause this schedule</Text>
        <ManagedScheduleReview draft={replace.draft} config={replace.config} timeZone={timeZone} />
      </>}
    </>
  )
}

type ScheduleBridge = {
  api: ManagedBridge
  onChange: OrbitBridge['onChange']
  openRun(id: string): void
}

export function ManagedScheduleCard({ runId, api, onChange, openRun }: ScheduleBridge & { runId: string }) {
  const [conversation, setConversation] = useState<ManagedConversation | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string>()
  const [editorId, setEditorId] = useState<string>()
  const [requestId, setRequestId] = useState<string>()
  const answer = useAction()
  const row = useRef<HTMLElement>(null)
  useEffect(() => {
    let generation = 0
    const refresh = () => {
      const n = ++generation
      void api.conversation(runId).then((next) => {
        if (n !== generation) return
        setConversation(next)
        setEditorId((id) => next.drafts.some((draft) => draft.id === id) ? id : undefined)
        setReadError(null)
      }, (err) => {
        if (n === generation) setReadError(errorMessage(err))
      })
    }
    const off = onChange((event) => {
      if (event.kind === 'portable' || (event.kind === 'managed-request' && event.runId === runId)) refresh()
    })
    refresh()
    return () => {
      ++generation
      off()
    }
  }, [api, onChange, runId])

  const drafts = conversation?.drafts ?? []
  const draft = drafts.find((item) => item.id === (editorId ?? selected)) ?? drafts[0]
  const editAgent = (id?: string) => {
    if (id) setSelected(id)
    setEditorId(id)
  }
  const request = conversation?.request
  const reviewing = !!request && request.id === requestId
  const error = readError ?? answer.error
  if (!draft && !request && !error) return null
  const reviewButton = request && (
    <Button hierarchy="primary" aria-haspopup="dialog" onClick={() => setRequestId(request.id)}>Review request</Button>
  )
  return (
    <section className={styles.card} aria-label={MANAGED_AGENTS_LABEL} ref={row} tabIndex={-1}>
      {draft ? (
        <ScheduleSummary runId={runId} draft={draft} drafts={drafts} api={api} onChange={onChange}
          openRun={openRun} editing={draft.id === editorId} editAgent={editAgent} request={request} reviewButton={reviewButton} />
      ) : request && (
        <div className={styles.summary}>
          <CalendarClock className={styles.mark} size={19} aria-hidden />
          <div className={styles.identity}>
            <Text variant="body-emphasis-sm" as="div">{request.draft.definition.name}</Text>
            <Text variant="body-sm" tone="secondary">Click Review request to decide · {reviewCopy(request).action}</Text>
          </div>
          <div className={styles.actions}>{reviewButton}</div>
        </div>
      )}
      {reviewing && (
        <ScheduleDialog title={reviewCopy(request).action} description={reviewCopy(request).effect} busy={answer.busy}
          close={() => setRequestId(undefined)} fallbackFocus={() => row.current?.focus()}>
          <RequestReview request={request} />
          {error && <Text variant="body-sm" tone="system-destructive" role="alert">{error}</Text>}
          <div className={styles.footer}>
            <Button hierarchy="ghost" disabled={answer.busy}
              onClick={() => void answer.run(() => api.answer(runId, request.id, false))}>Dismiss request</Button>
            <Button hierarchy="primary" disabled={answer.busy || !!readError}
              onClick={() => void answer.run(() => api.answer(runId, request.id, true))}>{reviewCopy(request).action}</Button>
          </div>
        </ScheduleDialog>
      )}
      {error && !reviewing && <Text variant="body-sm" tone="system-destructive" role="alert">{error}</Text>}
    </section>
  )
}

function ScheduleSummary({ runId, draft, drafts, api, onChange, openRun, editing, editAgent, request, reviewButton }: ScheduleBridge & {
  runId: string
  draft: ManagedDraft
  drafts: ManagedDraft[]
  editing: boolean
  editAgent(id?: string): void
  request: ManagedRequest | null | undefined
  reviewButton?: ReactNode
}) {
  const { state, readError } = useManagedState(api, draft, onChange, runId)
  const settings = useAction()
  const launch = useAction()
  const saved = state?.binding
  const status = readError ? 'Unavailable' : !state ? 'Loading' : !saved?.approved ? 'Needs approval'
    : saved.enabled ? 'Active' : saved.time ? 'Paused' : 'Manual'
  const next = saved?.enabled && state?.nextAt != null ? managedDate(state.nextAt, state.timeZone) : null
  const error = readError ?? launch.error ?? state?.error
  return (
    <>
      <div className={styles.summary}>
        <CalendarClock className={styles.mark} size={19} aria-hidden />
        <div className={styles.identity}>
          <div className={styles.name}>
            <Text variant="body-emphasis-sm" as="span" title={draft.definition.name}>{draft.definition.name}</Text>
            <span className={styles.status} data-status={status}>{status}</span>
          </div>
          <Text variant="body-sm" tone="secondary" as="div" className={styles.timing}>
            {saved ? scheduleLabel(saved) : state && !readError ? 'Set up local runs' : 'Managed schedule'}
            {next && <span>Next run {next}</span>}
          </Text>
          {request && <Text variant="body-sm" tone="secondary" as="div" className={styles.pending}>
            Click Review request to decide · {reviewCopy(request).action}{request.draft.id !== draft.id && ` · ${request.draft.definition.name}`}
          </Text>}
        </div>
        <div className={styles.actions}>
          <Button hierarchy={request || saved?.approved ? 'ghost' : 'secondary'} startIcon={<Settings2 />} aria-haspopup="dialog" disabled={!state}
            onClick={() => editAgent(draft.id)}>{drafts.length > 1 ? 'Manage agents' : saved ? 'Edit schedule' : 'Set up schedule'}</Button>
          {reviewButton || (saved?.approved && (
            <Button hierarchy="primary" startIcon={<Play />} disabled={!state?.canRun || launch.busy || !!readError}
              onClick={() => void launch.run(() => api.runNow(draft, saved.token))}>Run now</Button>
          ))}
        </div>
      </div>
      {error && !editing && <Text variant="body-sm" tone="system-destructive" role="alert">{error}</Text>}
      {editing && (
        <ScheduleDialog title="Schedule settings" description={draft.definition.name} busy={settings.busy} close={() => editAgent()}>
          {state ? <ManagedScheduleEditor key={draft.id + ':' + draft.revision} api={api} draft={draft} state={state} readError={readError}
            action={settings} close={() => editAgent()} openRun={openRun} onSelectAgent={editAgent}
            agents={drafts.map(({ id, definition }) => ({ value: id, label: definition.name }))} /> : <Text variant="body-sm" role={readError ? 'alert' : 'status'}>{readError ?? 'Loading settings…'}</Text>}
        </ScheduleDialog>
      )}
    </>
  )
}

function ScheduleDialog({ title, description, close, busy, fallbackFocus, children }: {
  title: string
  description: string
  close(): void
  busy: boolean
  fallbackFocus?(): void
  children: ReactNode
}) {
  const opener = useRef(document.activeElement)
  const heading = useRef<HTMLHeadingElement>(null)
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && close()}>
      <DialogPortal>
        <Dialog.Overlay className={dialog.overlay} />
        <Dialog.Content className={`${dialog.content} ${styles.dialog}`}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            heading.current?.focus()
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus()
            else fallbackFocus?.()
          }}
          onEscapeKeyDown={(event) => {
            if (busy || event.target instanceof HTMLElement && event.target.closest('[role="listbox"]')) event.preventDefault()
          }}
          onInteractOutside={(event) => event.preventDefault()}>
          <header className={styles.dialogHeader}>
            <Dialog.Title asChild>
              <Text variant="heading-h3" as="h2" ref={heading} tabIndex={-1}>{title}</Text>
            </Dialog.Title>
            <Dialog.Description asChild>
              <Text variant="body-sm" tone="secondary">{description}</Text>
            </Dialog.Description>
            <Dialog.Close asChild>
              <Button className={styles.close} hierarchy="ghost" iconOnly startIcon={<X />} aria-label="Close dialog" disabled={busy} />
            </Dialog.Close>
          </header>
          <div className={styles.dialogBody}>{children}</div>
        </Dialog.Content>
      </DialogPortal>
    </Dialog.Root>
  )
}
