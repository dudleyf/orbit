import { Button, Text } from '@orbit/design-system'
import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react'
import { compare, type Launch, type Preview, type Target } from '../../shared/linear'
import type { OrbitBridge, Provider } from '../../shared/types'
import { TicketMark, ticketForIssue } from '../board/TicketChip'
import { HELD } from '../composer/ComposerShell'
import { updateDraft, useDraftValue } from '../composer/drafts'
import { PERMISSION_LABEL } from '../composer/PermissionPicker'
import { recordSent } from '../composer/promptHistory'
import { PROVIDER_LABEL } from '../composer/send'
import { SessionComposer } from '../composer/SessionComposer'
import { readPreview, useLinearFolder, usePluginReview, type IssueDraft, type LinearState } from './useLinearProject'
import styles from './LinearView.module.css'

type Context = { preview?: Preview; moved?: Target; changed?: string[]; error?: string }

export function IssueComposer({ bridge, state, draft }: { bridge: OrbitBridge; state: LinearState; draft: IssueDraft }): JSX.Element {
  const { target, message } = draft
  const { accessLost, isDraftOpen } = state
  const uncertain = state.uncertain?.kind === 'issue' ? state.uncertain : undefined
  const sending = useDraftValue(message, 'sending')
  const files = useDraftValue(message, 'files')
  const dock = useRef<HTMLDivElement>(null)
  const [context, setContext] = useState<Context>({})
  const [expanded, expand] = useState(false)
  const [attempt, retry] = useState(0)
  const { review, recipient } = usePluginReview(draft, attempt)
  const row = state.issueAt(target)
  const removed = !draft.source && state.hasLoaded(target) && !row
  const { preview, moved, changed, error } = context
  const issue = preview?.detail.issue ?? row
  const partial = !!preview?.missing.length

  const root = useLinearFolder(bridge)

  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    expand(false)
    dock.current?.querySelector('textarea')?.focus()
    return () => { mounted.current = false }
  }, [draft])

  const isActive = () => mounted.current && isDraftOpen(draft)

  useLayoutEffect(() => {
    let current = true
    setContext({})
    if (draft.source && !review) return
    // A send can finish while the composer is closed. Keep the review for any edits that survived it.
    if (!message.text && !message.files.length && !message.extraFolders && !message.reading.count) delete message.reviewed
    void readPreview(bridge, target, review).then(result => {
      if (!current || !isActive()) return
      if (result.kind === 'transient') return setContext({ error: result.message })
      if (result.kind !== 'ok') return accessLost(result)
      const fresh = result.value
      const decision = compare({ target, hashes: message.reviewed ?? fresh.review.hashes }, fresh, false)
      if (decision.kind === 'moved') return setContext({ moved: decision.target })
      const changed = decision.kind === 'changed' ? decision.sections : undefined
      if (changed) expand(true)
      setContext({ preview: fresh, changed })
    })
    return () => { current = false }
  }, [bridge, draft, target, message, attempt, review, removed, accessLost, isDraftOpen])

  // Only the section hashes travel with an unsent draft. Always fetch the body again on return.
  useEffect(() => {
    if (preview) message.reviewed = preview.review.hashes
  }, [message, preview])

  async function send(request: Launch) {
    if (!isActive()) return HELD
    let result
    try {
      result = await (draft.source
        ? bridge.linear.start(request, { source: draft.source, approvalRevision: draft.approvalRevision })
        : bridge.linear.start(request))
    } catch {
      // IPC may have lost a committed receipt. Never substitute a new prompt or a new UUID for that send.
      if (!uncertain) state.remember(draft, { kind: 'issue', request, files })
      return HELD
    }
    if (result.kind !== 'ok') {
      if (isActive()) {
        if (result.kind === 'transient') setContext({ ...(draft.source ? {} : context), error: result.message })
        else accessLost(result)
      }
      return HELD
    }
    if (uncertain) state.received(draft, request.requestId)
    const outcome = result.value
    if (outcome.kind === 'invalid') {
      if (isActive()) {
        updateDraft(message, { problem: outcome.message })
        if (draft.source) retry(n => n + 1)
      }
      return HELD
    }
    if (outcome.kind === 'created') {
      if (isActive()) state.closeDraft(draft)
      return outcome.runId
    }
    if (!isActive()) return HELD
    if (outcome.kind === 'moved') setContext({ moved: outcome.target })
    else {
      setContext({ preview: outcome.preview, changed: outcome.kind === 'changed' ? outcome.sections : undefined })
      expand(true)
    }
    return HELD
  }

  async function reconcile() {
    if (!uncertain || message.sending) return
    updateDraft(message, { sending: true })
    try {
      if (await send(uncertain.request) === HELD) return
      // Preserve edits made since the original send, including newly attached files.
      const { input } = uncertain.request
      recordSent(input.text)
      updateDraft(message, {
        text: message.text.trim() === input.text ? '' : message.text,
        files: message.files.filter(file => !uncertain.files.includes(file)),
        extraFolders: message.extraFolders === input.extraFolders ? null : message.extraFolders,
      })
    } finally {
      updateDraft(message, { sending: false })
    }
  }

  function heading(provider: Provider) {
    const original = uncertain?.request.input
    return (
      <>
        <div className={styles.heading}>
          <Text variant="body-emphasis-sm">{issue?.title}</Text>
          {issue && <TicketMark tickets={[ticketForIssue(issue)]} variant="reference" />}
          <Text variant="body-sm" tone="secondary">{PROVIDER_LABEL[provider]}</Text>
          <Button hierarchy="ghost" size="xs" disabled={!preview} aria-expanded={expanded && !!preview}
            onClick={() => expand(!expanded)}>{expanded ? 'Hide context' : 'View context'}</Button>
          <Button hierarchy="ghost" size="xs" onClick={() => state.closeDraft(draft)}>Close</Button>
        </div>
        {changed && <Text role="status" variant="body-sm">Changed in Linear · {changed.join(', ')}</Text>}
        {preview && expanded && <>
          <Text variant="body-xs" tone="secondary">{PROVIDER_LABEL[provider]} receives this context. It stays in session history after you send.</Text>
          <Text as="pre" className={styles.context} variant="body-sm">{preview.body}</Text>
        </>}
        {root.error && <Text role="alert" variant="body-sm" tone="system-warning">{root.error}</Text>}
        {original ? (
          <Text role="alert" className={styles.retry} variant="body-sm" tone="system-warning">
            {error ?? 'Delivery is uncertain.'} Retry the original send to {PROVIDER_LABEL[original.provider]} in {original.folder} with {PERMISSION_LABEL[original.permissionProfile]}.
            <Button hierarchy="link" size="xs" disabled={sending} onClick={reconcile}>Retry send</Button>
          </Text>
        ) : moved ? (
          <Text role="status" variant="body-sm">This issue moved to another project. <Button hierarchy="link" size="xs" onClick={() => state.followIssue(draft, moved)}>Follow issue</Button></Text>
        ) : (error || partial) && (
          <Text role="alert" variant="body-sm" tone="system-warning">
            {error ?? 'Unavailable from Linear · ' + preview!.missing.join(', ')}
            <Button hierarchy="link" size="xs" disabled={sending} onClick={() => retry(n => n + 1)}>Retry context</Button>
          </Text>
        )}
      </>
    )
  }

  const { folders, chooseFolder, checkFolder } = bridge.sessions
  const blocked = uncertain || moved ? 'Send is paused.' : preview ? null : error ? 'Retry to verify this issue.' : 'Loading issue context…'
  return (
    <div ref={dock}>
      <SessionComposer draft={message} placeholder="What would you like the agent to do?"
        blocked={blocked}
        mode={{
          kind: 'start', folders, chooseFolder, checkFolder, settings: bridge.settings,
          linear: {
            kind: 'issue',
            heading, recipient, defaultFolder: root.value,
            useAsDefault: root.useAsDefault,
            preview,
          },
          onStart: async input => preview && !uncertain
            ? send({ requestId: review?.requestId ?? crypto.randomUUID(), review: preview.review, acceptMissing: partial, input })
            : HELD,
        }} />
    </div>
  )
}
