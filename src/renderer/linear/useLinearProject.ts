import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { isRecord, isUuid } from '../../shared/guards'
import type { Catalog, Issue, IssueMatch, Launch, Preview, ProjectLaunch, ProjectReview, Read, Review, Scope, Selection, Target } from '../../shared/linear'
import type { TreeView } from '../../shared/linearTree'
import type { OrbitBridge, OutsideRow } from '../../shared/types'
import { draftFor, useDrafts, type Draft } from '../composer/drafts'
import { keep } from '../state/useOrbit'
import { useSettingsChoice } from '../state/useSettingsChoice'
import { useLinearLinks } from './useLinearLinks'
import { read } from './linkDiscovery'

type Failure = Exclude<Read<never>, { kind: 'ok' }>
type Anchor = { top: number; issueId?: string; offset?: number }
export type IssueDraft = { kind: 'issue'; key: string; target: Target; message: Draft & { reviewed?: Review['hashes'] } }
export type ProjectDraft = { kind: 'project'; key: string; target: Selection; message: Draft & { projectReview?: ProjectReview } }
type LinearDraft = IssueDraft | ProjectDraft
type Uncertain = { files: Draft['files'] } & ({ kind: 'issue'; request: Launch } | { kind: 'project'; request: ProjectLaunch })
type Snapshot = {
  draft: LinearDraft | null
  catalog: Catalog | null
  selection: Selection | null
  issues: Issue[]
  view: TreeView & { expandedHistory: Set<string>; projectSessionsOpen: boolean }
  loading: boolean
  error: Failure | null
  updatedAt: string | null
  inspection: { issueId: string; result: Read<Preview> | null } | null
}

export interface LinearState extends Snapshot {
  links: ReturnType<typeof useLinearLinks>
  select(projectId: string, issue?: IssueMatch): void
  lookup: OrbitBridge['linear']['lookup']
  issueProjects: OrbitBridge['linear']['issueProjects']
  mine: boolean
  working: boolean
  toggleFilter(name: 'mine' | 'working'): void
  refresh(): void
  inspect(target: Target): void
  openDraft(target: Target): void
  openProjectDraft(): void
  projectDraftButton: RefObject<HTMLButtonElement>
  closeDraft(): void
  accessLost(error: Failure): void
  uncertain?: Uncertain
  remember(launch: Uncertain | null): void
  created(): void
  search(query: string): void
  showAll(): void
  fold(id: string, expanded: boolean, onPath?: boolean): void
  showHistory(destinationId: string, open: boolean): void
  foldProjectSessions(): void
  reveal(ids: Set<string>): void
  restoreScroll(): void
  scroller: RefObject<HTMLDivElement>
  settingsError: boolean
}

const empty = (): Snapshot => ({
  draft: null, catalog: null, selection: null, issues: [], view: preferences(null),
  loading: true, error: null, updatedAt: null, inspection: null,
})

const accountKey = (s: Scope) => 'linear.' + s.workspaceId + '.' + s.userId
const projectKey = (s: Selection) => accountKey(s) + '.' + s.projectId

function stored(raw: string | null): Record<string, unknown> {
  try {
    const value: unknown = raw && JSON.parse(raw)
    if (isRecord(value)) return value
  } catch {
    // A malformed local preference should never prevent browsing.
  }
  return {}
}

function preferences(raw: string | null): Snapshot['view'] {
  const { all, folds, projectSessionsOpen } = stored(raw)
  const valid: Record<string, boolean> = {}
  if (isRecord(folds)) {
    for (const [id, open] of Object.entries(folds)) if (isUuid(id) && typeof open === 'boolean') valid[id] = open
  }
  return { all: all === true, folds: valid, revealed: new Set(), expandedHistory: new Set(), query: '',
    projectSessionsOpen: projectSessionsOpen !== false }
}

function anchor(raw: string | null): Anchor {
  const { top, issueId, offset } = stored(raw)
  if (typeof top !== 'number' || !Number.isFinite(top) || top < 0) return { top: 0 }
  return isUuid(issueId) && typeof offset === 'number' && Number.isFinite(offset) ? { top, issueId, offset } : { top }
}

/** The scroller is the rows' offset parent. Find the top visible row without measuring the whole project. */
function position(el: HTMLDivElement): Anchor {
  const top = el.scrollTop
  const rows = el.querySelector('[data-issue-rows]')?.children
  if (!rows?.length || top < (rows[0] as HTMLElement).offsetTop) return { top }
  let low = 0
  let high = rows.length
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2)
    if ((rows[mid] as HTMLElement).offsetTop > top) high = mid
    else low = mid
  }
  const row = rows[low] as HTMLElement
  return { top, issueId: row.dataset.issueId, offset: top - row.offsetTop }
}

export async function readPreview(bridge: OrbitBridge, at: Target): Promise<Read<Preview>> {
  const result = await read(bridge.linear.preview(at))
  if (result.kind !== 'ok') return result
  const { target } = result.value.review
  const { issue, project } = result.value.detail
  if (accountKey(target) !== accountKey(at)) return { kind: 'denied', message: 'The Linear account changed. Choose a project again.' }
  if (target.issueId !== at.issueId || issue.id !== at.issueId || project.id !== target.projectId || issue.projectId !== project.id) {
    return { kind: 'transient', message: 'Could not verify this issue and project. Try again.' }
  }
  return result
}

export function useLinearFolder(bridge: OrbitBridge) {
  // The recent list is capped. A saved root may still exist even when it isn't on the list.
  const readDefault = useCallback(async (settings: OrbitBridge['settings']) => {
    const folder = await settings.get('linear.folder')
    return folder?.startsWith('/') && !(await bridge.sessions.goneFolders([folder])).length ? folder : null
  }, [bridge])
  const root = useSettingsChoice(bridge.settings, null, readDefault)
  return { ...root, useAsDefault: (folder: string) => root.write(folder, [['linear.folder', folder]]) }
}

const noRows: OutsideRow[] = []

export function useLinearProject(bridge: OrbitBridge, visible: boolean, readingThread = false, rows: OutsideRow[] = noRows): LinearState {
  const [state, set] = useState(empty)
  // A move changes the project, never the owner of an unsent message or an outstanding receipt.
  const drafts = useDrafts()
  const [uncertain, setUncertain] = useState<Record<string, Uncertain>>({})
  const [settingsError, setSettingsError] = useState(false)
  const [filter, setFilter] = useState<{ account: string; mine: boolean; working: boolean }>()
  const lookup = useCallback((scope: Scope, number: string) => read(bridge.linear.lookup(scope, number)), [bridge])
  const issueProjects = useCallback((scope: Scope, ids: string[]) => read(bridge.linear.issueProjects(scope, ids)), [bridge])
  const selected = useRef<Selection | null>(null)
  const generation = useRef(0)
  const following = useRef<number>()
  // Each opening gets a distinct request, even if the same issue is closed and immediately reopened.
  const inspection = useRef<{ issue: Issue } | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const projectDraftButton = useRef<HTMLButtonElement>(null)
  const scroll = useRef<Anchor>({ top: 0 })
  const searchScroll = useRef<Anchor>({ top: 0 })
  // A successful read of the scroll position cannot clear a failed write of the project selection.
  const failedSettings = useRef(new Set<string>())
  const preference = useCallback((key: string, ok: boolean) => {
    if (ok) failedSettings.current.delete(key)
    else failedSettings.current.add(key)
    setSettingsError(failedSettings.current.size > 0)
  }, [])
  const save = useCallback((key: string, value: string) => {
    void bridge.settings.set(key, value).then(() => preference(key, true), () => preference(key, false))
  }, [bridge, preference])

  const clear = useCallback((catalog: Catalog | null, error: Failure | null = null) => {
    selected.current = null
    inspection.current = null
    set({ ...empty(), catalog, error, loading: false })
  }, [])

  const fail = useCallback((error: Failure) => {
    if (error.kind === 'transient') {
      set(old => ({ ...old, loading: false, error }))
    } else {
      // A preview can also discover lost access while a project refresh is in flight.
      generation.current++
      clear(null, error)
    }
  }, [clear])

  const load = useCallback(async (choice?: { catalog?: Catalog; projectId: string; follow?: IssueDraft; issue?: IssueMatch }) => {
    const request = ++generation.current
    if (choice?.follow) following.current = request
    const current = () => generation.current === request
    const get = (key: string) => bridge.settings.get(key).then(
      value => { if (current()) preference(key, true); return value },
      () => { if (current()) preference(key, false); return null },
    )
    set(old => ({ ...old, loading: true, error: null }))
    // The catalog verifies identity and project membership on every refresh. A choice uses the already visible
    // catalog, and the reader independently verifies the workspace and user before listing that project's issues.
    const result = choice?.catalog ? { kind: 'ok' as const, value: choice.catalog } : await read(bridge.linear.catalog())
    if (!current()) return
    following.current = undefined
    if (result.kind !== 'ok') return fail(result)
    const catalog = result.value
    const key = accountKey(catalog.scope)
    if (!choice?.catalog) {
      const [mine, working] = await Promise.all([get(key + '.mine'), get(key + '.working')])
      if (!current()) return
      setFilter(old => old?.account === key ? old : { account: key, mine: mine === 'true', working: working === 'true' })
    }
    if (choice?.follow && (accountKey(choice.follow.target) !== key || !catalog.projects.some(p => p.id === choice.projectId))) {
      return fail({ kind: 'denied', message: 'The destination project is no longer accessible.' })
    }
    const previous = selected.current
    if (previous && (accountKey(previous) !== key || !catalog.projects.some(p => p.id === previous.projectId))) clear(catalog)
    const projectId = choice?.projectId ?? selected.current?.projectId ?? await get(key + '.project')
    if (!current()) return
    if (!projectId || !catalog.projects.some(p => p.id === projectId)) return clear(catalog)

    const at = { ...catalog.scope, projectId }
    if (choice) save(key + '.project', projectId)
    if (selected.current?.projectId !== projectId) {
      inspection.current = null
      // A visit interrupted during restoration must read these preferences again on return.
      selected.current = null
      set({ ...empty(), selection: at, catalog, draft: choice?.follow ?? null })
      const [prefs, saved] = await Promise.all([get(projectKey(at) + '.view'), get(projectKey(at) + '.scroll')])
      if (!current()) return
      selected.current = at
      scroll.current = anchor(saved)
      set(old => ({ ...old, view: preferences(prefs) }))
    } else {
      set(old => ({ ...old, catalog }))
    }
    const rows = await read(bridge.linear.issues(at))
    if (!current()) return
    if (rows.kind !== 'ok') return fail(rows)
    if (rows.value.some(row => row.projectId !== at.projectId)) {
      return fail({ kind: 'transient', message: 'Linear returned issues from a different project.' })
    }
    const updatedAt = new Date().toISOString()
    // Invalidate a moved or changed row before a late preview (including a denial) can affect this snapshot.
    const before = inspection.current?.issue
    const after = before && rows.value.find(row => row.id === before.id)
    const unchanged = after && keep(before, after) === before
    const jump = choice?.issue
    const found = jump && rows.value.some(row => row.id === jump.id)
    if (!unchanged || jump) inspection.current = null
    if (found) scroll.current = { top: 0, issueId: jump.id, offset: -56 }
    set(old => ({
      ...old, issues: rows.value, loading: false, updatedAt,
      error: jump && !found ? { kind: 'transient', message: jump.key + ' is no longer in this project.' } : null,
      inspection: unchanged && !jump ? old.inspection : null,
      view: found ? { ...old.view, query: '', jump: { id: jump.id } } : old.view,
    }))
  }, [bridge, clear, fail, preference, save])

  useEffect(() => {
    if (!visible) {
      // Reading a linked thread pauses polling without ending the project visit.
      set(old => {
        const reset = !readingThread && (old.view.revealed.size > 0 || old.view.expandedHistory.size > 0)
        if (!reset && !old.inspection) return old
        const view = reset ? { ...old.view, revealed: new Set<string>(), expandedHistory: new Set<string>() } : old.view
        return { ...old, inspection: null, view }
      })
      return
    }
    void load()
    const timer = setInterval(() => void load(), 300_000)
    return () => {
      clearInterval(timer)
      generation.current++
      inspection.current = null
    }
  }, [visible, readingThread, load])

  const { selection, view } = state
  const key = selection && projectKey(selection)
  const query = view.query.trim()
  const ready = state.updatedAt !== null
  // A result list has a temporary anchor of its own for Back. Restore by issue even if a branch above grew.
  const restoreScroll = useCallback(() => {
    const el = scroller.current
    if (!el || !visible || !ready) return
    const { issueId, offset, top } = query ? searchScroll.current : scroll.current
    const row = issueId && el.querySelector<HTMLElement>(`[data-issue-id="${issueId}"]`)
    el.scrollTop = row ? row.offsetTop + (offset ?? 0) : top
  }, [visible, ready, query, view.jump])
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !visible || !ready || !key) return
    // Save only after scrolling settles, or immediately when leaving the list. Search never writes this anchor.
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: Anchor | null = null
    const flush = () => {
      clearTimeout(timer)
      if (pending) save(key + '.scroll', JSON.stringify(pending))
      pending = null
    }
    const remember = () => {
      if (query) {
        searchScroll.current = position(el)
        return
      }
      pending = scroll.current = position(el)
      clearTimeout(timer)
      timer = setTimeout(flush, 200)
    }
    el.addEventListener('scroll', remember)
    return () => {
      el.removeEventListener('scroll', remember)
      flush()
    }
  }, [key, ready, visible, query, save])

  async function inspect(at: Target) {
    const { issueId } = at
    const issue = state.issues.find(row => row.id === issueId)
    if (!selection || projectKey(at) !== key || !issue) return
    if (state.inspection?.issueId === issueId && state.inspection.result?.kind !== 'transient') {
      inspection.current = null
      set(old => ({ ...old, inspection: null }))
      return
    }
    const request = { issue }
    inspection.current = request
    set(old => ({ ...old, inspection: { issueId, result: null } }))
    let result = await readPreview(bridge, at)
    if (request !== inspection.current) return
    if (result.kind === 'denied' || result.kind === 'unavailable') return fail(result)
    if (result.kind === 'ok' && result.value.review.target.projectId !== at.projectId) {
      result = { kind: 'transient', message: 'This issue moved. Refresh the project.' }
    }
    set(old => old.inspection?.issueId === issueId ? { ...old, inspection: { issueId, result } } : old)
  }

  function showDraft(draft: LinearDraft | null) {
    // Supersede only a pending follow, leaving ordinary refreshes and their access checks intact.
    const cancelFollow = following.current === generation.current
    if (cancelFollow) generation.current++
    set(old => ({ ...old, draft, loading: old.loading && !cancelFollow }))
  }

  function change(preferences: Partial<Pick<Snapshot['view'], 'all' | 'folds' | 'projectSessionsOpen'>>, dismissJump = false) {
    const { all, folds, projectSessionsOpen } = { ...view, ...preferences }
    if (key) save(key + '.view', JSON.stringify({ all, folds, projectSessionsOpen: projectSessionsOpen ? undefined : false }))
    set(old => ({ ...old, view: { ...old.view, ...preferences, jump: dismissJump ? undefined : old.view.jump } }))
  }

  const reveal = useCallback((revealed: Set<string>) => {
    if (revealed.size > view.revealed.size) set(old => old.view === view ? { ...old, view: { ...view, revealed } } : old)
  }, [view])

  const showHistory = useCallback((destinationId: string, open: boolean) => set(old => {
    if (old.view.expandedHistory.has(destinationId) === open) return old
    const expandedHistory = new Set(old.view.expandedHistory)
    if (open) expandedHistory.add(destinationId)
    else expandedHistory.delete(destinationId)
    return { ...old, view: { ...old.view, expandedHistory } }
  }), [])

  const account = state.catalog && accountKey(state.catalog.scope)
  const links = useLinearLinks(bridge, visible, rows, state, fail)
  const mine = filter?.account === account && filter.mine
  const working = filter?.account === account && filter.working
  return {
    ...state, links, scroller, projectDraftButton, restoreScroll, settingsError, inspect, reveal, accessLost: fail, lookup, issueProjects, mine, working,
    toggleFilter: name => {
      if (!account || filter?.account !== account) return
      setFilter({ ...filter, [name]: !filter[name] })
      save(account + '.' + name, String(!filter[name]))
    },
    openDraft: target => {
      if (!selection || accountKey(selection) !== accountKey(target)) return
      const key = accountKey(target) + '.' + target.issueId
      const draft: IssueDraft = { kind: 'issue', key, target, message: draftFor(drafts, key) }
      if (selection.projectId !== target.projectId) void load({ projectId: target.projectId, follow: draft })
      else showDraft(draft)
    },
    openProjectDraft: () => {
      if (!selection) return
      const key = projectKey(selection) + '.project-draft'
      showDraft({ kind: 'project', key, target: { ...selection }, message: draftFor(drafts, key) })
    },
    closeDraft: () => showDraft(null),
    uncertain: state.draft ? uncertain[state.draft.key] : undefined,
    remember: launch => {
      const key = state.draft!.key
      setUncertain(old => {
        const next = { ...old }
        if (launch) next[key] = launch
        else delete next[key]
        return next
      })
    },
    created: () => set(old => old.draft === state.draft ? { ...old, draft: null } : old),
    select: (projectId, issue) => {
      if (state.catalog?.projects.some(p => p.id === projectId)) void load({ catalog: state.catalog, projectId, issue })
    },
    refresh: () => void load(),
    search: query => {
      if (query.trim() !== view.query.trim()) searchScroll.current = { top: 0 }
      set(old => ({ ...old, view: { ...old.view, query } }))
    },
    showAll: () => change({ all: !view.all }),
    fold: (id, expanded, onPath) => change({ folds: { ...view.folds, [id]: expanded } }, onPath),
    foldProjectSessions: () => change({ projectSessionsOpen: !view.projectSessionsOpen }),
    showHistory,
  }
}
