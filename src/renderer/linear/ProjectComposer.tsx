import { Button, Text } from '@orbit/design-system'
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type JSX } from 'react'
import { compareProject, type ProjectLaunch, type ProjectOutcome, type ProjectPreview, type Read, type Selection } from '../../shared/linear'
import { modelRoute } from '../../shared/models'
import type { OrbitBridge } from '../../shared/types'
import { HELD } from '../composer/ComposerShell'
import { updateDraft, useDraftValue } from '../composer/drafts'
import { PERMISSION_LABEL } from '../composer/PermissionPicker'
import { recordSent } from '../composer/promptHistory'
import { SessionComposer } from '../composer/SessionComposer'
import { OpenExternal } from '../openExternal'
import { useAgents } from '../state/useAgents'
import { read } from './linkDiscovery'
import { useLinearFolder, type LinearState, type ProjectDraft } from './useLinearProject'
import styles from './LinearView.module.css'

type Failure = Exclude<Read<never>, { kind: 'ok' }>
type Context = { preview?: ProjectPreview; changed?: string[]; error?: Extract<Failure, { kind: 'transient' }> }

function verify(target: Selection, preview: ProjectPreview): Failure | null {
  const reviewed = preview.review.target
  if (reviewed.workspaceId !== target.workspaceId || reviewed.userId !== target.userId) {
    return { kind: 'denied', message: 'The Linear account changed. Choose a project again.' }
  }
  if (reviewed.kind !== 'project' || reviewed.projectId !== target.projectId || preview.missing.some(part => part !== 'milestones')) {
    return { kind: 'transient', message: 'Could not verify the full Linear project context. Try again.' }
  }
  return null
}

export function ProjectComposer({ bridge, state, draft }: { bridge: OrbitBridge; state: LinearState; draft: ProjectDraft }): JSX.Element {
  const { target, message } = draft
  const { accessLost } = state
  const uncertain = state.uncertain?.kind === 'project' ? state.uncertain : undefined
  const sending = useDraftValue(message, 'sending')
  const files = useDraftValue(message, 'files')
  const open = useContext(OpenExternal)
  const root = useLinearFolder(bridge)
  const { detected } = useAgents()
  const available = detected?.codex === 'installed'
  const dock = useRef<HTMLDivElement>(null)
  const contextId = useId()
  const [context, setContext] = useState<Context>({})
  const [expanded, expand] = useState(false)
  const [attempt, retry] = useState(0)
  const { changed, error } = context
  // A receipt retry replays the original review. A new preview only applies to a fresh send.
  const preview = uncertain ? undefined : context.preview
  const project = state.catalog?.projects.find(item => item.id === target.projectId)
  const active = useRef<Selection | null>(null)
  const codexAvailable = useRef(available)

  useLayoutEffect(() => {
    codexAvailable.current = available
  }, [available])
  useLayoutEffect(() => {
    active.current = target
    dock.current?.querySelector('textarea')?.focus()
    return () => { active.current = null }
  }, [target])

  useEffect(() => {
    let current = true
    setContext({})
    // A draft keeps its reviewed revision. Read the body again when reopened.
    if (!message.text && !message.files.length && !message.extraFolders && !message.reading.count) delete message.projectReview
    void read(bridge.linear.projectPreview(target)).then(result => {
      if (!current || active.current !== target) return
      if (result.kind === 'transient') return setContext({ error: result })
      if (result.kind !== 'ok') return accessLost(result)
      const fresh = result.value
      const failure = verify(target, fresh)
      if (failure?.kind === 'transient') return setContext({ error: failure })
      if (failure) return accessLost(failure)
      const decision = compareProject(message.projectReview ?? fresh.review, fresh, false)
      const changed = decision.kind === 'changed' ? decision.sections : undefined
      if (changed) expand(true)
      setContext({ preview: fresh, changed })
    })
    return () => { current = false }
  }, [bridge, target, message, attempt, accessLost])

  useEffect(() => {
    if (preview) message.projectReview = preview.review
  }, [message, preview])

  async function send(request: ProjectLaunch) {
    if (active.current !== target || !codexAvailable.current) return HELD
    let result: Read<ProjectOutcome>
    try {
      result = await bridge.linear.startProject(request)
    } catch {
      if (!uncertain) state.remember({ kind: 'project', request, files })
      return HELD
    }
    if (result.kind !== 'ok') {
      if (active.current === target) {
        if (result.kind === 'transient') setContext({ error: result })
        else accessLost(result)
      }
      return HELD
    }
    if (uncertain) state.remember(null)
    const outcome = result.value
    if (outcome.kind === 'invalid') {
      updateDraft(message, { problem: outcome.message })
      return HELD
    }
    if (outcome.kind === 'created') {
      state.created()
      if (active.current === target) state.projectDraftButton.current?.focus()
      return outcome.runId
    }
    if (active.current !== target) return HELD
    const failure = verify(target, outcome.preview)
    if (failure?.kind === 'transient') setContext({ error: failure })
    else if (failure) accessLost(failure)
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

  function heading() {
    const original = uncertain?.request.input
    const projectUrl = error?.projectUrl
    return (
      <>
        <div className={styles.heading}>
          <Text variant="body-emphasis-sm" title={project?.name}>{project?.name}</Text>
          <Text variant="body-sm" tone="secondary">Codex</Text>
          {!original && (
            <Button hierarchy="ghost" size="xs" disabled={!preview} aria-expanded={expanded && !!preview}
              aria-controls={preview && expanded ? contextId : undefined}
              onClick={() => expand(!expanded)}>{preview && expanded ? 'Hide context' : 'View context'}</Button>
          )}
          <Button hierarchy="ghost" size="xs" onClick={() => {
            state.closeDraft()
            state.projectDraftButton.current?.focus()
          }}>Close</Button>
        </div>
        {preview && changed && <Text role="status" variant="body-sm">Changed in Linear · {changed.join(', ')}</Text>}
        {preview && expanded && <>
          <Text variant="body-xs" tone="secondary">Codex receives this context. It stays in session history after you send.</Text>
          <Text as="pre" id={contextId} tabIndex={0} className={styles.context} variant="body-sm">{preview.body}</Text>
        </>}
        {root.error && <Text role="alert" variant="body-sm" tone="system-warning">{root.error}</Text>}
        {error && (
          <div className={styles.contextActions}>
            <Text role="alert" variant="body-sm" tone="system-warning">{error.message}</Text>
            {projectUrl && <Button hierarchy="link" size="xs" onClick={() => open(projectUrl)}>Open project in Linear</Button>}
          </div>
        )}
        {original ? (
          <div className={styles.contextActions}>
            <Text role="alert" className={styles.retry} variant="body-sm" tone="system-warning">
              Delivery is uncertain. Retry the original send to Codex in {original.folder} with {PERMISSION_LABEL[original.permissionProfile]}.
            </Text>
            <Button hierarchy="link" size="xs" disabled={sending || !available} onClick={reconcile}>Retry send</Button>
          </div>
        ) : (error || !!preview?.missing.length) && (
          <div className={styles.contextActions}>
            {!error && <Text role="alert" variant="body-sm" tone="system-warning">Unavailable from Linear · milestones</Text>}
            <Button hierarchy="link" size="xs" disabled={sending} onClick={() => retry(n => n + 1)}>Retry</Button>
          </div>
        )}
      </>
    )
  }

  const { folders, chooseFolder, checkFolder } = bridge.sessions
  const blocked = !available ? 'Codex is unavailable.' : uncertain ? 'Send is paused.'
    : preview ? null : error ? 'Retry to verify this project.' : 'Loading project context…'
  return (
    <div ref={dock}>
      <SessionComposer draft={message} placeholder="What would you like the agent to do?" blocked={blocked}
        mode={{
          kind: 'start', folders, chooseFolder, checkFolder, settings: bridge.settings,
          linear: { kind: 'project', heading, defaultFolder: root.value, useAsDefault: root.useAsDefault, preview },
          onStart: async input => preview && !uncertain && input.provider === 'codex' && !modelRoute(input.model, input.provider)
            ? send({ requestId: crypto.randomUUID(), review: preview.review, acceptMissing: !!preview.missing.length, input })
            : HELD,
        }} />
    </div>
  )
}
