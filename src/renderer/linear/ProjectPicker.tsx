import { Button, DropdownMenu, DropdownMenuList, Input, InputControlItem, MenuOption, Text } from '@orbit/design-system'
import { ChevronDown, FolderKanban, Pin } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { issueNumber, type Catalog, type IssueMatch, type Read } from '../../shared/linear'
import { TicketMark, ticketForIssue } from '../board/TicketChip'
import { suggestions, type ProjectOption } from './projectOptions'
import type { LinearState } from './useLinearProject'
import styles from './LinearView.module.css'

type Answer = { number: string; result: Read<IssueMatch[]> }

export function ProjectPicker({ catalog, state }: { catalog: Catalog; state: LinearState }) {
  const { scope, projects } = catalog
  const { lookup, accessLost, mine, working } = state
  const [input, setInput] = useState<string | null>(null)
  const [answer, setAnswer] = useState<Answer>()
  const [active, setActive] = useState<string>()
  const field = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const submitted = useRef(false)
  const list = useId()
  const open = input !== null
  const text = input?.trim() ?? ''
  const number = issueNumber(text, catalog.workspaceSlug)
  const filtered = open ? projects.filter(p => (!mine || p.mine) && (!working || state.sessions.working.has(p.id))) : []
  const result = number && answer?.number === number ? answer.result : null
  const checkingWork = working && (state.loading || state.links.loading || state.links.resolvingIssues)
  const waiting = (!!number && !result) || checkingWork
  const matches = result?.kind === 'ok' ? result.value : []
  const options = open ? suggestions(filtered, text, matches) : []
  const id = (option: ProjectOption) => list + '-' + (option.issue ?? option.project).id
  const index = Math.max(0, options.findIndex(option => id(option) === active))
  const activeId = options[index] && id(options[index])

  function edit(value: string | null) {
    submitted.current = false
    setInput(value)
    setActive(undefined)
    setAnswer(undefined)
  }

  function choose(option: ProjectOption) {
    edit(null)
    trigger.current?.focus()
    state.select(option.project.id, option.issue)
  }

  function toggle(name: 'mine' | 'working') {
    submitted.current = false
    setActive(undefined)
    state.toggleFilter(name)
    field.current?.focus()
  }

  useEffect(() => {
    if (!number) return
    let live = true
    const timer = setTimeout(async () => {
      const result = await lookup(scope, number)
      if (!live) return
      if (result.kind === 'denied' || result.kind === 'unavailable') return accessLost(result)
      setAnswer({ number, result })
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [number, input, scope, lookup, accessLost])

  // Wait for the shared index and any issue-number result before applying an early Enter.
  useEffect(() => {
    if (!submitted.current || waiting) return
    submitted.current = false
    if (number) {
      if (matches.length === 1 && options[0]?.issue) choose(options[0])
    } else if (!state.links.error && options.length === 1) choose(options[0])
  }, [result, waiting])

  useLayoutEffect(() => {
    if (open) field.current?.focus()
  }, [open])
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId])

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      edit(null)
      trigger.current?.focus()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!options.length) return
      submitted.current = false
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(id(options[(index + step + options.length) % options.length]))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (waiting && !active) submitted.current = true
      else if (options[index] && (!number || active || (matches.length === 1 && options[index].issue))) choose(options[index])
    }
  }

  const message = checkingWork ? 'Checking projects with working sessions…'
    : waiting ? 'Looking up ' + number + '…'
    : result?.kind === 'transient' ? result.message
    : working && state.links.error?.kind === 'transient' ? 'Could not check all working sessions. Retry links to try again.'
    : mine && projects.some(p => p.mine === undefined) ? 'Could not load all assignments. Refresh to retry.'
    : options.length ? null
    : matches.length && matches.every(i => !i.projectId) ? 'No project assigned to ' + number + '.'
    : working && !state.sessions.working.size ? 'No projects with working sessions right now.'
    : working && mine ? 'No matches in My projects with working sessions. Try turning off a filter.'
    : working ? 'No matches in projects with working sessions. Turn off the filter to search all projects.'
    : mine ? 'No matches in My projects. Turn off the filter to search all projects.'
    : number ? 'No available project for ' + number + '.'
    : 'No matching projects.'

  return (
    <div className={styles.picker} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) edit(null)
    }}>
      <Button ref={trigger} data-linear-picker-trigger hierarchy="secondary" size="xs" aria-label="Projects" aria-expanded={open}
        aria-controls={open ? list : undefined} startIcon={<FolderKanban />} endIcon={<ChevronDown />}
        onClick={() => edit(open ? null : '')}>
        Projects <span className={styles.projectCount}>{state.projects.length}</span>
      </Button>
      {open && (
        <DropdownMenu className={styles.projectMenu}>
          <div className={styles.pickerInput}>
            <Input ref={field} icon={<FolderKanban />} role="combobox" aria-label="Project" autoComplete="off" spellCheck={false}
              aria-expanded={open} aria-controls={list} aria-autocomplete="list" aria-activedescendant={activeId}
              placeholder="Find a project or issue number" value={input}
              onChange={e => edit(e.target.value)} onKeyDown={keys} />
            <div className={styles.pickerFilters}>
              <InputControlItem variant="checkbox" className={styles.all} label="My projects"
                title="Projects you lead, belong to or have an assigned issue in"
                state={mine ? 'selected' : 'enabled'} onMouseDown={event => event.preventDefault()}
                onToggle={() => toggle('mine')} />
              <InputControlItem variant="checkbox" className={styles.all} label="Working sessions"
                title="Projects with at least one linked session in Working"
                state={working ? 'selected' : 'enabled'} onMouseDown={event => event.preventDefault()}
                onToggle={() => toggle('working')} />
            </div>
          </div>
          <DropdownMenuList id={list} role="listbox" aria-label="Projects" aria-busy={waiting} aria-multiselectable>
            {options.map((option, i) => {
              const { project, issue } = option
              const label = issue?.title ?? project.name
              const pinned = state.prefs.pins.includes(project.id)
              return (
                <MenuOption key={id(option)} id={id(option)} label={label} description={issue && project.name}
                  count={issue ? <TicketMark tickets={[ticketForIssue(issue)]} variant="reference" /> : (
                    <span className={styles.pickerProjectKey}>{project.key}
                      <Pin aria-hidden size={13} fill={pinned ? 'currentColor' : 'none'} />
                    </span>
                  )}
                  aria-label={issue ? issue.key + ' · ' + label + ' · ' + project.name : label}
                  active={i === index} selected={!issue && pinned}
                  onMouseDown={event => event.preventDefault()}
                  onMouseMove={() => { submitted.current = false; setActive(id(option)) }} onClick={() => choose(option)} />
              )
            })}
          </DropdownMenuList>
          {message && <Text className={styles.pickerNote} variant="body-sm" tone="secondary" role="status">{message}</Text>}
        </DropdownMenu>
      )}
    </div>
  )
}
