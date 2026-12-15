import { DropdownMenu, DropdownMenuList, Input, InputControlItem, MenuOption, Text } from '@orbit/design-system'
import { ChevronDown, FolderKanban } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { issueNumber, type Catalog, type IssueMatch, type Project, type Read } from '../../shared/linear'
import type { LinearState } from './useLinearProject'
import styles from './LinearView.module.css'

type Option = { project: Project; issue?: IssueMatch }
type Answer = { number: string; result: Read<IssueMatch[]> }

function suggestions(projects: Project[], text: string, matches: IssueMatch[]): Option[] {
  const options: Option[] = []
  for (const issue of matches) {
    const project = projects.find(p => p.id === issue.projectId)
    if (project) options.push({ project, issue })
  }
  const words = text.toLowerCase().split(/\s+/)
  const prefix = text.toUpperCase()
  for (const project of projects) {
    const name = project.name.toLowerCase()
    if (words.every(word => name.includes(word)) || (prefix.startsWith('P-') && project.key.startsWith(prefix))) options.push({ project })
  }
  return options
}

// Session updates arrive more often than the set of working issues changes. Only query for a new
// set of unknown IDs or a refreshed catalog, and never load the issue trees of other projects.
function useWorkingProjects(catalog: Catalog, state: LinearState, workingIssues: Set<string>, open: boolean) {
  const { issueProjects, accessLost, working, issues, links } = state
  const [answer, setAnswer] = useState<{ catalog: Catalog; ids: string; result: Read<string[]> }>()
  const remaining = new Set(open && working ? workingIssues : [])
  const projects = new Set<string>()
  if (remaining.size) {
    for (const issue of issues) {
      if (remaining.delete(issue.id)) projects.add(issue.projectId)
    }
    if (catalog.scope.workspaceId === links.scope?.workspaceId && catalog.scope.userId === links.scope.userId) {
      for (const id of remaining) {
        const issue = links.issues.get(id)
        if (!issue) continue
        remaining.delete(id)
        if (issue.projectId) projects.add(issue.projectId)
      }
    }
  }
  const ids = [...remaining].sort().join(',')
  useEffect(() => {
    if (!ids) {
      setAnswer(undefined)
      return
    }
    let live = true
    void issueProjects(catalog.scope, ids.split(',')).then(result => {
      if (!live) return
      if (result.kind === 'denied' || result.kind === 'unavailable') return accessLost(result)
      setAnswer({ catalog, ids, result })
    })
    return () => { live = false }
  }, [catalog, ids, issueProjects, accessLost])
  const result = answer?.catalog === catalog && answer.ids === ids ? answer.result : null
  if (result?.kind === 'ok') for (const id of result.value) projects.add(id)
  return { projects, loading: !!ids && !result, error: result?.kind === 'transient' }
}

export function ProjectPicker({ catalog, state, workingIssues }: { catalog: Catalog; state: LinearState; workingIssues: Set<string> }) {
  const { scope, projects } = catalog
  const { lookup, accessLost, mine, working } = state
  const [input, setInput] = useState<string | null>(null)
  const [answer, setAnswer] = useState<Answer>()
  const [active, setActive] = useState<string>()
  const field = useRef<HTMLInputElement>(null)
  const submitted = useRef(false)
  const list = useId()
  const open = input !== null
  const text = input?.trim() ?? ''
  const number = issueNumber(text, catalog.workspaceSlug)
  const current = projects.find(p => p.id === state.selection?.projectId)
  const activeWork = useWorkingProjects(catalog, state, workingIssues, open)
  const filtered = open ? projects.filter(p => (!mine || p.mine) && (!working || activeWork.projects.has(p.id))) : []
  const result = number && answer?.number === number ? answer.result : null
  const waiting = (!!number && !result) || activeWork.loading
  const matches = result?.kind === 'ok' ? result.value : []
  const options = open ? suggestions(filtered, text, matches) : []
  const id = (option: Option) => list + '-' + (option.issue ?? option.project).id
  const index = Math.max(0, options.findIndex(option => id(option) === active))
  const activeId = options[index] && id(options[index])

  function edit(value: string | null) {
    submitted.current = false
    setInput(value)
    setActive(undefined)
    setAnswer(undefined)
  }

  function choose(option: Option) {
    edit(null)
    field.current?.blur()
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

  // Enter can precede either lookup. Only auto-select a unique match. Teams can share a number.
  useEffect(() => {
    if (!submitted.current || waiting) return
    submitted.current = false
    if (number) {
      if (matches.length === 1 && options[0]?.issue) choose(options[0])
    } else if (!activeWork.error && options.length === 1) choose(options[0])
  }, [result, waiting])

  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId])

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      edit(null)
      event.currentTarget.blur()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!options.length) return
      submitted.current = false
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(id(options[(index + step + options.length) % options.length]))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (waiting && !active) submitted.current = true
      else if (options[index]) choose(options[index])
    }
  }

  const message = activeWork.loading ? 'Checking projects with working sessions…'
    : waiting ? 'Looking up ' + number + '…'
    : result?.kind === 'transient' ? result.message
    : activeWork.error ? 'Could not check all working sessions. Refresh to retry.'
    : mine && projects.some(p => p.mine === undefined) ? 'Could not load all assignments. Refresh to retry.'
    : options.length ? null
    : matches.length && matches.every(i => !i.projectId) ? 'No project assigned to ' + number + '.'
    : working && !activeWork.projects.size ? 'No projects with working sessions right now. Use + beside an issue to start one.'
    : working && mine ? 'No matches in My projects with working sessions. Try turning off a filter.'
    : working ? 'No matches in projects with working sessions. Turn off the filter to search all projects.'
    : mine ? 'No matches in My projects. Turn off the filter to search all projects.'
    : number ? 'No available project for ' + number + '.'
    : 'No matching projects.'

  return (
    <>
      <div className={styles.picker}>
        <label className={styles.projectField}>
          <Input ref={field} icon={<FolderKanban />} role="combobox" aria-label="Project" autoComplete="off" spellCheck={false}
            aria-expanded={open} aria-controls={open ? list : undefined} aria-autocomplete="list" aria-activedescendant={activeId}
            placeholder="Find a project or issue number" value={input ?? current?.name ?? ''}
            onFocus={() => edit('')} onChange={e => edit(e.target.value)} onBlur={() => edit(null)} onKeyDown={keys} />
        </label>
        <ChevronDown aria-hidden size={16} />
        {open && (
          <DropdownMenu className={styles.projectMenu} onMouseDown={event => event.preventDefault()}>
            <DropdownMenuList id={list} role="listbox" aria-label="Projects" aria-busy={waiting}>
              {options.map((option, i) => {
                const { project, issue } = option
                const label = issue ? issue.key + ' · ' + issue.title : project.name
                return (
                  <MenuOption key={id(option)} id={id(option)} label={label} description={issue && project.name}
                    count={project.key} aria-label={issue ? label + ' · ' + project.name : label}
                    active={i === index} selected={i === index}
                    onMouseMove={() => { submitted.current = false; setActive(id(option)) }} onClick={() => choose(option)} />
                )
              })}
            </DropdownMenuList>
            {message && <Text className={styles.pickerNote} variant="body-sm" tone="secondary" role="status">{message}</Text>}
          </DropdownMenu>
        )}
      </div>
      <InputControlItem variant="checkbox" className={styles.all} label="My projects"
        title="Projects you lead, belong to or have an assigned issue in"
        state={mine ? 'selected' : 'enabled'} onMouseDown={event => event.preventDefault()}
        onToggle={() => toggle('mine')} />
      <InputControlItem variant="checkbox" className={styles.all} label="Working sessions"
        title="Projects with at least one linked session in Working"
        state={working ? 'selected' : 'enabled'} onMouseDown={event => event.preventDefault()}
        onToggle={() => toggle('working')} />
    </>
  )
}
