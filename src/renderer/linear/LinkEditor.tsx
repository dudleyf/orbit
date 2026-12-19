import { Button, DropdownMenuList, Input, InputControlItem, MenuOption, Text } from '@orbit/design-system'
import * as Dialog from '@radix-ui/react-dialog'
import { Search, Unlink, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { issueNumber, type IssueMatch, type LinkSave, type Read, type Scope } from '../../shared/linear'
import { versionMatches, type LinkEntry, type LinkVersion } from '../../shared/linearLinks'
import { rowTitle } from '../../shared/outside'
import type { OutsideRow } from '../../shared/types'
import { DialogPortal } from '../DialogPortal'
import dialog from '../dialog.module.css'
import { suggestions as projectSuggestions, type ProjectOption } from './projectOptions'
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
  // Moving or unlinking can remove the entire session row in Linear.
  const [fallback] = useState(() => opener?.closest('[data-issue-id], [data-project-sessions]')?.querySelector<HTMLElement>('button:enabled'))
  const error = links.error ?? (onLinear && !state.catalog ? state.error : null)
  const entry = links.book.entries[row.cardKey]
  const linked = entry?.primary || entry?.directProjectId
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
              <Text as="h2" variant="heading-h3">{linked ? 'Manage Linear links' : 'Link to Linear'}</Text>
            </Dialog.Title>
            <Dialog.Description asChild>
              <Text variant="body-sm" tone="secondary" className={styles.session} title={rowTitle(row)}>{rowTitle(row)}</Text>
            </Dialog.Description>
          </header>
          {scope ? (
            <EditLinks key={scope.workspaceId + scope.userId + onLinear} state={state} scope={scope} cardKey={row.cardKey} />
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

type Destination = Pick<LinkEntry, 'primary' | 'directProjectId' | 'related'>
type Draft = Destination & { version: LinkVersion; selected: IssueMatch[] }
type DestinationKind = 'Project' | 'Issue'
const unlinked: Destination = { primary: null, related: [] }

function EditLinks({ state, scope, cardKey }: { state: LinearState; scope: Scope; cardKey: string }) {
  const { links } = state
  const { error, loading, saving, issues, projectCatalog, projectNames } = links
  const entry = links.book.entries[cardKey]
  const [draft, setDraft] = useState<Draft>()
  const [failure, setFailure] = useState<Exclude<LinkSave, { kind: 'ok' }>>()
  const candidates = links.candidates.get(cardKey)
  const suggestions = candidates && entry?.primary !== null
    ? [...(candidates.automatic ? [candidates.automatic] : []), ...candidates.suggestions] : []
  const initialTab = entry?.directProjectId || (!entry?.primary && !suggestions.length) ? 'Project' : 'Issue'
  const [tab, setTab] = useState<DestinationKind>(initialTab)
  const [mine, setMine] = useState(true)
  const [clearCount, setClearCount] = useState(0)
  const saveButton = useRef<HTMLButtonElement>(null)
  // Keep UUIDs even when a read cannot return the current title or project. Only the user can drop one.
  const { primary, directProjectId, related } = draft ?? entry ?? unlinked
  const ids = primary ? [primary, ...related] : related
  const selected = draft?.selected ?? []
  const conflict = !!draft && !versionMatches(entry, draft.version)
  const busy = loading || saving
  const linked = !!(entry?.primary || entry?.directProjectId)
  const unlinking = linked && !primary && !directProjectId
  const changed = !!draft && (linked || !!primary || !!directProjectId)

  function stage(destination: Destination, added?: IssueMatch) {
    setFailure(undefined)
    const version: LinkVersion = draft?.version ?? {
      expectedRevision: entry?.revision ?? 0,
      ...(entry?.launchRunId ? { expectedLaunchRunId: entry.launchRunId } : {}),
    }
    setDraft({ ...destination, version, selected: added ? [...selected, added] : selected })
  }

  function chooseIssue(issue: IssueMatch) {
    // With an issue destination, subsequent selections add references as before.
    stage(primary ? { primary, related: [...related, issue.id] } : { primary: issue.id, related }, issue)
  }

  function destinationName(destination?: Destination) {
    if (destination?.directProjectId) return projectNames.get(destination.directProjectId) ?? 'Project unavailable'
    if (destination?.primary) return issueFor(destination.primary)?.key ?? 'Issue unavailable'
    return 'No Linear destination'
  }

  function issueFor(id: string) {
    return issues.get(id) ?? selected.find(item => item.id === id)
  }

  async function save() {
    if (!draft || !changed || conflict || busy) return
    const result = await links.save({
      cardKey, ...draft.version, primary, related, ...(directProjectId ? { directProjectId } : {}),
    }, selected)
    if (result.kind === 'ok') links.closeLinks()
    else {
      if (result.kind === 'projectUnavailable') setDraft(undefined)
      setFailure(result)
    }
  }

  useLayoutEffect(() => {
    if (unlinking) saveButton.current?.focus()
  }, [unlinking])

  useLayoutEffect(() => {
    if (draft?.directProjectId && projectCatalog && !projectNames.has(draft.directProjectId)) setDraft(undefined)
  }, [draft, projectCatalog, projectNames])

  const warning = conflict ? 'These links changed while you were editing.' : error?.message ?? failure?.message
  return (
    <>
      <div className={styles.body}>
        {unlinking ? (
          <Text variant="body-sm" role="status">Saving will remove all links and stop automatic matching for this session.</Text>
        ) : (
          <>
            <div className={styles.destinations} role="group" aria-label="Destination type">
              {(['Project', 'Issue'] as const).map(kind => (
                <Button key={kind} size="sm" hierarchy={tab === kind ? 'secondary' : 'ghost'}
                  aria-pressed={tab === kind} disabled={saving} onClick={() => setTab(kind)}>{kind}</Button>
              ))}
            </div>
            {tab === 'Project' ? (
              <ProjectSearch state={state} scope={scope} mine={mine} toggleMine={() => setMine(!mine)} clearCount={clearCount}
                disabled={busy || conflict} currentId={directProjectId}
                choose={id => stage({ primary: null, directProjectId: id, related: primary ? [primary, ...related] : related })} />
            ) : (
              <IssuePicker key={clearCount + ':' + ids.join(',')} state={state} scope={scope} ids={ids} selected={selected} suggestions={suggestions}
                disabled={busy || conflict} related={!!primary} add={chooseIssue} />
            )}
          </>
        )}
        {draft && changed ? (
          <div className={styles.summary} aria-live="polite">
            <Text variant="body-xs" tone="secondary">Current destination</Text>
            <Text variant="body-sm">{destinationName(entry)}</Text>
            <Text variant="body-xs" tone="secondary">New destination</Text>
            <Text variant="body-sm">{destinationName(draft)}</Text>
          </div>
        ) : directProjectId && (
          <div className={styles.issue}>
            <div className={styles.info}>
              <Text variant="body-xs" tone="secondary">Project · {source[entry!.source]}</Text>
              <Text variant="body-sm">{destinationName(entry)}</Text>
            </div>
          </div>
        )}
        <div aria-live="polite">
          {ids.map((id, index) => {
            const isPrimary = id === primary
            const issue = issueFor(id)
            const name = issue?.key ?? 'unavailable issue ' + index
            return (
              <div key={id} className={styles.issue}>
                <div className={styles.info}>
                  <Text variant="body-xs" tone="secondary">
                    {isPrimary ? 'Primary' : 'Related'}
                    {isPrimary && entry?.primary === id && <> · <span>{source[entry.source]}</span></>}
                    {issue?.projectId === null && ' · No project'}
                  </Text>
                  {issue ? (
                    <Text variant="body-sm"><strong>{issue.key}</strong> <span>{issue.title}</span></Text>
                  ) : <Text variant="body-sm" tone="secondary">Issue unavailable</Text>}
                </div>
                {!isPrimary && (
                  <>
                    {issue && <Button size="xs" hierarchy="ghost" aria-label={`Make ${name} primary`} disabled={busy || !!conflict}
                      onClick={() => {
                        setTab('Issue')
                        stage({ primary: id, related: ids.filter(other => other !== id) })
                      }}>Make primary</Button>}
                    <Button size="xs" hierarchy="ghost" iconOnly startIcon={<X />} aria-label={`Remove ${name}`}
                      disabled={busy || conflict} onClick={() => stage({ primary, directProjectId, related: related.filter(other => other !== id) })} />
                  </>
                )}
              </div>
            )
          })}
        </div>
        {warning && (
          <Text variant="body-sm" tone="system-warning" role="alert">
            {warning} {(error || conflict || failure?.kind !== 'projectUnavailable') && <Button hierarchy="link" size="xs" disabled={busy} onClick={() => {
              setFailure(undefined)
              if (conflict) {
                setDraft(undefined)
                setTab(initialTab)
              }
              else void links.retry()
            }}>{conflict ? 'Reload links' : 'Retry'}</Button>}
          </Text>
        )}
      </div>
      <footer className={styles.footer}>
        {(primary || directProjectId) && <Button size="xs" hierarchy="ghost" startIcon={<Unlink />} className={styles.unlink}
          disabled={busy || conflict} onClick={() => {
            stage(unlinked)
            setClearCount(count => count + 1)
          }}>{linked ? 'Unlink' : 'Clear'}</Button>}
        <Button disabled={saving} onClick={links.closeLinks}>Cancel</Button>
        <Button ref={saveButton} hierarchy={unlinking ? 'destructive' : 'primary'} disabled={busy || conflict || !changed}
          onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button>
      </footer>
    </>
  )
}

function ProjectSearch({ state, scope, mine, toggleMine, clearCount, disabled, currentId, choose }: {
  state: LinearState; scope: Scope; mine: boolean; toggleMine(): void; disabled: boolean; currentId?: string
  clearCount: number; choose(id: string): void
}) {
  const { lookup, links: { projectCatalog, loadProjects, rememberProjects, accessLost } } = state
  const [catalogAnswer, setCatalogAnswer] = useState<Read<null>>()
  const [catalogAttempt, retryCatalog] = useState(0)
  const [input, setInput] = useState('')
  const [answer, setAnswer] = useState<Read<IssueMatch[]>>()
  const [attempt, retry] = useState(0)
  const [index, setIndex] = useState(0)
  const field = useRef<HTMLInputElement>(null)
  const submitted = useRef(false)
  const list = useId()
  const catalog = catalogAnswer?.kind === 'ok' ? projectCatalog : null
  const text = input.trim()
  const number = catalog && issueNumber(text, catalog.workspaceSlug)
  const waiting = !!number && !answer
  const matches = answer?.kind === 'ok' ? answer.value : []
  const projects = catalog?.projects.filter(project => !mine || project.mine) ?? []
  const options = projectSuggestions(projects, text, matches).filter(option => option.project.id !== currentId)
  const optionId = (option: ProjectOption) => list + '-' + (option.issue ?? option.project).id
  const active = options[index] ?? options[0]
  const activeId = active && optionId(active)

  function edit(value: string) {
    submitted.current = false
    setInput(value)
    setAnswer(undefined)
    setIndex(0)
  }

  function select(option: ProjectOption) {
    if (disabled) return
    choose(option.project.id)
    edit('')
    field.current?.focus()
  }

  useLayoutEffect(() => {
    if (!clearCount) return
    edit('')
    field.current?.focus()
  }, [clearCount])

  useLayoutEffect(() => {
    let live = true
    setCatalogAnswer(undefined)
    setAnswer(undefined)
    void loadProjects(scope).then(result => {
      if (!live) return
      if (result.kind === 'denied' || result.kind === 'unavailable') return accessLost(result)
      if (result.kind === 'ok') {
        rememberProjects(result.value)
        setCatalogAnswer({ kind: 'ok', value: null })
      } else setCatalogAnswer(result)
    })
    return () => { live = false }
  }, [scope, catalogAttempt, loadProjects, accessLost, rememberProjects])

  useLayoutEffect(() => {
    if (!number || disabled) return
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
  }, [scope, input, number, attempt, disabled, lookup, accessLost])

  useEffect(() => {
    if (!submitted.current || waiting) return
    submitted.current = false
    if (options.length === 1 && (!number || (matches.length === 1 && options[0].issue))) select(options[0])
  }, [answer, waiting])

  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId])

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (waiting) submitted.current = true
      else if (active) select(active)
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length) {
      event.preventDefault()
      setIndex((index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
    }
  }

  const error = catalogAnswer?.kind === 'transient' ? catalogAnswer : answer?.kind === 'transient' ? answer : null
  const note = !catalog ? 'Loading projects…' : waiting ? 'Looking up ' + number + '…'
    : options.length ? null : matches.length && matches.every(issue => !issue.projectId) ? 'No project assigned to ' + number + '.'
    : !text && currentId && projects.some(project => project.id === currentId) ? null
    : mine ? 'No matches in My projects. Turn off the filter to search all projects.' : 'No matching projects.'
  return (
    <div className={styles.picker}>
      <Input autoFocus ref={field} role="combobox" icon={<Search />} aria-label="Linear project" disabled={disabled}
        aria-expanded={!!active} aria-autocomplete="list" aria-controls={active ? list : undefined} aria-activedescendant={activeId}
        autoComplete="off" spellCheck={false} placeholder="Find a project by name or issue" value={input}
        onChange={event => edit(event.target.value)} onKeyDown={keys} />
      <InputControlItem variant="checkbox" label="My projects" title="Projects you lead, belong to or have an assigned issue in"
        state={mine ? 'selected' : 'enabled'} disabled={disabled}
        onToggle={() => {
          submitted.current = false
          setIndex(0)
          toggleMine()
          field.current?.focus()
        }} />
      {active && (
        <DropdownMenuList id={list} className={styles.options} role="listbox" aria-label="Matching projects"
          onMouseDown={event => event.preventDefault()}>
          {options.map((option, i) => {
            const { project, issue } = option
            const id = optionId(option)
            return <MenuOption key={id} id={id} active={option === active} selected={option === active}
              label={project.name} description={issue && (issue.key + ' · ' + issue.title)} count={project.key}
              aria-label={issue ? project.name + ' · ' + issue.key : project.name}
              onMouseMove={() => setIndex(i)} onClick={() => select(option)} />
          })}
        </DropdownMenuList>
      )}
      {error ? (
        <Text variant="body-sm" role="alert" tone="system-warning">
          {error.message} <Button size="xs" hierarchy="link" disabled={disabled} onClick={() => {
            edit(input)
            if (!catalog) retryCatalog(n => n + 1)
            else retry(n => n + 1)
            field.current?.focus()
          }}>Retry</Button>
        </Text>
      ) : note && <Text variant="body-sm" tone="secondary" role="status">{note}</Text>}
    </div>
  )
}

type Option = { key: string; issue?: IssueMatch; description?: string }

/** Suggested keys stay local until chosen. The first selection is primary and the rest start as related. */
function IssuePicker({ state, scope, ids, selected, suggestions, disabled, related, add }: {
  state: LinearState; scope: Scope; ids: string[]; selected: IssueMatch[]
  suggestions: { key: string; source: keyof typeof source }[]
  disabled: boolean; related: boolean; add(issue: IssueMatch): void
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

  useLayoutEffect(() => {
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
        placeholder={related ? 'Add a related issue by key or URL' : 'Find an issue by key or URL'}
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
