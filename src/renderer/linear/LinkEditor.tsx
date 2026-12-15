import { Button, DropdownMenuList, Input, MenuOption, Text } from '@orbit/design-system'
import * as Dialog from '@radix-ui/react-dialog'
import { Search, Unlink, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { issueNumber, type IssueMatch, type Read, type Scope } from '../../shared/linear'
import { versionMatches, type LinkVersion } from '../../shared/linearLinks'
import { rowTitle } from '../../shared/outside'
import type { OutsideRow } from '../../shared/types'
import { DialogPortal } from '../DialogPortal'
import dialog from '../dialog.module.css'
import type { LinearState } from './useLinearProject'
import styles from './LinkEditor.module.css'

const source = {
  title: 'From session title', message: 'From first message', branch: 'From branch',
  worktree: 'From worktree', created: 'Created by this session', launch: 'Selected at launch', manual: 'Linked manually',
}

export function LinkEditor({ row, state, onLinear }: { row: OutsideRow; state: LinearState; onLinear: boolean }) {
  const { links } = state
  const { scope, saving, closeLinks } = links
  const [opener] = useState(() => document.activeElement as HTMLElement | null)
  // Changing a primary or unlinking can remove the entire session row in Linear.
  const [fallback] = useState(() => opener?.closest('[data-issue-id]')?.querySelector<HTMLElement>('button:enabled'))
  const error = links.error ?? (onLinear && !state.catalog ? state.error : null)
  const linked = links.book.entries[row.cardKey]?.primary
  return (
    <Dialog.Root open onOpenChange={open => !open && !saving && closeLinks()}>
      <DialogPortal>
        <Dialog.Overlay className={dialog.overlay} />
        <Dialog.Content className={`${dialog.content} ${styles.dialog}`} onCloseAutoFocus={event => {
          event.preventDefault()
          if (opener?.isConnected) opener.focus()
          else if (onLinear) fallback?.focus()
          else document.querySelector<HTMLElement>(`[data-linear-card="${CSS.escape(row.cardKey)}"]`)?.focus()
        }}>
          <header>
            <Dialog.Title asChild>
              <Text as="h2" variant="heading-h3">{linked ? 'Manage Linear links' : 'Link to Linear issue'}</Text>
            </Dialog.Title>
            <Dialog.Description asChild>
              <Text variant="body-sm" tone="secondary" className={styles.session} title={rowTitle(row)}>{rowTitle(row)}</Text>
            </Dialog.Description>
          </header>
          {scope ? (
            <EditLinks key={scope.workspaceId + scope.userId} state={state} scope={scope} cardKey={row.cardKey} />
          ) : (
            <>
              {error && !links.loading && !(onLinear && state.loading)
                ? <Text variant="body-sm" tone="system-warning" role="alert">
                    {error.message} <Button hierarchy="link" size="xs" onClick={onLinear ? state.refresh : links.retry}>Retry</Button>
                  </Text>
                : <Text variant="body-sm" role="status">Checking Linear access…</Text>}
              <footer className={styles.footer}><Button onClick={closeLinks}>Cancel</Button></footer>
            </>
          )}
        </Dialog.Content>
      </DialogPortal>
    </Dialog.Root>
  )
}

type Draft = { ids: string[]; version: LinkVersion; selected: IssueMatch[] }

function EditLinks({ state, scope, cardKey }: { state: LinearState; scope: Scope; cardKey: string }) {
  const { links } = state
  const { error, loading, saving, issues } = links
  const entry = links.book.entries[cardKey]
  const [draft, setDraft] = useState<Draft>()
  const [failure, setFailure] = useState<string>()
  // Keep UUIDs even when a read cannot return the current title or project. Only the user can drop one.
  const ids = draft?.ids ?? (entry?.primary ? [entry.primary, ...entry.related] : [])
  const selected = draft?.selected ?? []
  const conflict = draft && !versionMatches(entry, draft.version)
  const busy = loading || saving
  const unlinking = entry?.primary && !ids.length
  const candidates = links.candidates.get(cardKey)
  const suggestions = candidates && entry?.primary !== null
    ? [...(candidates.automatic ? [candidates.automatic] : []), ...candidates.suggestions] : []

  function stage(ids: string[], added?: IssueMatch) {
    setFailure(undefined)
    const version: LinkVersion = { expectedRevision: entry?.revision ?? 0 }
    if (entry?.launchRunId) version.expectedLaunchRunId = entry.launchRunId
    setDraft({ ids, version, selected: added ? [...selected, added] : selected })
  }

  async function save() {
    if (!draft || conflict || busy) return
    const [primary = null, ...related] = ids
    const result = await links.save({ cardKey, ...draft.version, primary, related }, selected)
    if (result.kind === 'ok') links.closeLinks()
    else setFailure(result.message)
  }

  const warning = conflict ? 'These links changed while you were editing.' : error?.message ?? failure
  return (
    <>
      <div className={styles.body}>
        {unlinking ? (
          <Text variant="body-sm" role="status">Saving will remove all links and stop automatic matching for this session.</Text>
        ) : (
          <IssuePicker key={ids.join(',')} state={state} scope={scope} ids={ids} selected={selected} suggestions={suggestions}
            disabled={busy || !!conflict} add={issue => stage([...ids, issue.id], issue)} />
        )}
        <div aria-live="polite">
          {ids.map((id, index) => {
            const issue = issues.get(id) ?? selected.find(item => item.id === id)
            const name = issue?.key ?? 'unavailable issue ' + index
            return (
              <div key={id} className={styles.issue}>
                <div className={styles.info}>
                  <Text variant="body-xs" tone="secondary">
                    {index ? 'Related' : 'Primary'}
                    {!index && entry?.primary === id && <> · <span>{source[entry.source]}</span></>}
                    {issue?.projectId === null && ' · No project'}
                  </Text>
                  {issue ? (
                    <Text variant="body-sm"><strong>{issue.key}</strong> <span>{issue.title}</span></Text>
                  ) : <Text variant="body-sm" tone="secondary">Issue unavailable</Text>}
                </div>
                {index > 0 && (
                  <>
                    {issue && <Button size="xs" hierarchy="ghost" aria-label={`Make ${name} primary`} disabled={busy || !!conflict}
                      onClick={() => stage([id, ...ids.filter(other => other !== id)])}>Make primary</Button>}
                    <Button size="xs" hierarchy="ghost" iconOnly startIcon={<X />} aria-label={`Remove ${name}`}
                      disabled={busy || !!conflict} onClick={() => stage(ids.filter(other => other !== id))} />
                  </>
                )}
              </div>
            )
          })}
        </div>
        {warning && (
          <Text variant="body-sm" tone="system-warning" role="alert">
            {warning} <Button hierarchy="link" size="xs" disabled={busy} onClick={() => {
              setFailure(undefined)
              if (conflict) setDraft(undefined)
              else void links.retry()
            }}>{conflict ? 'Reload links' : 'Retry'}</Button>
          </Text>
        )}
      </div>
      <footer className={styles.footer}>
        {!!ids.length && <Button size="xs" hierarchy="ghost" startIcon={<Unlink />} className={styles.unlink}
          disabled={busy || !!conflict} onClick={() => stage([])}>{entry?.primary ? 'Unlink' : 'Clear'}</Button>}
        <Button disabled={saving} onClick={links.closeLinks}>Cancel</Button>
        <Button hierarchy={unlinking ? 'destructive' : 'primary'} disabled={busy || !!conflict || !draft || (!ids.length && !entry?.primary)}
          onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button>
      </footer>
    </>
  )
}

type Option = { key: string; issue?: IssueMatch; description?: string }

/** Suggested keys stay local until chosen. The first selection is primary and the rest start as related. */
function IssuePicker({ state, scope, ids, selected, suggestions, disabled, add }: {
  state: LinearState; scope: Scope; ids: string[]; selected: IssueMatch[]
  suggestions: { key: string; source: keyof typeof source }[]
  disabled: boolean; add(issue: IssueMatch): void
}) {
  const { lookup, links: { workspaceSlug, issues, accessLost } } = state
  const [input, setInput] = useState('')
  const [answer, setAnswer] = useState<Read<IssueMatch[]>>()
  const [attempt, retry] = useState(0)
  const [index, setIndex] = useState(0)
  const submitted = useRef(false)
  const field = useRef<HTMLInputElement>(null)
  const list = useId()
  const text = input.trim()
  const number = issueNumber(text, workspaceSlug)
  const known = new Map([...selected, ...issues.values()].map(issue => [issue.key, issue]))
  const local = number && known.get(number)
  const waiting = !!number && !local && !answer
  const matches = local ? [local] : answer?.kind === 'ok' ? answer.value : []
  const options: Option[] = (text
    ? matches.map(issue => ({ key: issue.key, issue, description: issue.projectId === null ? 'No project' : undefined }))
    : suggestions.map(item => ({ key: item.key, issue: known.get(item.key), description: source[item.source] })))
    .filter(option => !option.issue || !ids.includes(option.issue.id))
  const active = options[index] ?? options[0]
  const activeId = active && list + active.key

  function edit(value: string, submit = false) {
    submitted.current = submit
    setInput(value)
    setIndex(0)
    setAnswer(undefined)
  }

  function choose(option: Option) {
    if (disabled) return
    if (!option.issue) edit(option.key, true)
    else {
      add(option.issue)
      edit('')
    }
    field.current?.focus()
  }

  useEffect(() => {
    if (!number || local || disabled) return
    let live = true
    const timer = setTimeout(async () => {
      const result = await lookup(scope, number)
      if (!live) return
      if (result.kind === 'denied' || result.kind === 'unavailable') return accessLost(result)
      setAnswer(result)
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [scope, input, number, local, attempt, disabled, lookup, accessLost])

  useEffect(() => {
    if (!submitted.current || waiting) return
    submitted.current = false
    if (matches.length === 1 && active) choose(active)
  }, [answer, waiting])

  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId])

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (waiting) submitted.current = true
      else if (active) choose(active)
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length) {
      event.preventDefault()
      setIndex((index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
    }
  }

  const note = !text ? null : !number ? 'Enter an issue key, number or URL for this workspace.'
    : waiting ? 'Looking up ' + number + '…' : options.length ? null
    : matches.length ? 'Already linked.' : 'No matching issue.'
  return (
    <div className={styles.picker}>
      <Input autoFocus ref={field} role="combobox" icon={<Search />} aria-label="Linear issue" disabled={disabled}
        aria-expanded={!!active} aria-autocomplete="list" aria-controls={active ? list : undefined}
        aria-activedescendant={activeId} autoComplete="off" spellCheck={false}
        placeholder={ids.length ? 'Add a related issue by key or URL' : 'Find an issue by key or URL'}
        value={input} onChange={event => edit(event.target.value)} onKeyDown={keys} />
      {active && (
        <DropdownMenuList id={list} className={styles.options} role="listbox" aria-label={text ? 'Matching issues' : 'Suggested issues'}
          onMouseDown={event => event.preventDefault()}>
          {options.map((option, i) => (
            <MenuOption key={option.key} id={list + option.key} active={option === active} selected={option === active}
              label={option.issue ? option.key + ' · ' + option.issue.title : option.key} description={option.description}
              onMouseMove={() => setIndex(i)} onClick={() => choose(option)} />
          ))}
        </DropdownMenuList>
      )}
      {answer?.kind === 'transient' ? (
        <Text variant="body-sm" role="alert" tone="system-warning">
          {answer.message} <Button size="xs" hierarchy="link" onClick={() => {
            edit(input)
            retry(n => n + 1)
            field.current?.focus()
          }}>Retry</Button>
        </Text>
      ) : note && <Text variant="body-sm" tone="secondary" role="status">{note}</Text>}
    </div>
  )
}
