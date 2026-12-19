import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { EMPTY_LAYOUT } from '../../shared/board'
import { isRecord, isUuid } from '../../shared/guards'
import type { Catalog, Issue, IssueMatch, Launch, Preview, Project, ProjectLaunch, ProjectReview, Read, Review, Scope, Selection, Target } from '../../shared/linear'
import type { TreeView } from '../../shared/linearTree'
import { accountKey, pinnedProjects, stored } from '../../shared/linearStack'
import type { PluginAccess } from '../../shared/plugins/install'
import type { BoardLayout, OrbitBridge, OutsideRow, PluginReview, Provider } from '../../shared/types'
import { draftFor, useDrafts, type Draft } from '../composer/drafts'
import { keep } from '../state/useOrbit'
import { useSettingsChoice } from '../state/useSettingsChoice'
import { useLinearLinks } from './useLinearLinks'
import { read } from './linkDiscovery'
import { readStack, visibleProjects, writeStack, type StackPrefs } from './projectStack'
import { stackSessions, type StackSessions } from './sessions'
import { useStackScroll } from './stackScroll'
import { projectPagesAccountChanged, useProjectPages, type ProjectPage } from './useProjectPages'

type Failure = Exclude<Read<never>, { kind: 'ok' }>
type DraftAccess = PluginAccess | { source?: undefined; approvalRevision?: undefined }

export type IssueDraft = DraftAccess & { kind: 'issue'; key: string; target: Target; launcher: Target; issue: IssueMatch; message: Draft & { reviewed?: Review['hashes'] } }
export type ProjectDraft = DraftAccess & { kind: 'project'; key: string; target: Selection; message: Draft & { projectReview?: ProjectReview } }
type LinearDraft = IssueDraft | ProjectDraft
type Uncertain = { files: Draft['files'] } & ({ kind: 'issue'; request: Launch } | { kind: 'project'; request: ProjectLaunch })
type SectionView = Omit<TreeView, 'all' | 'query' | 'matchingIssues' | 'includeUnmatched'> & { expandedHistory: Set<string>; projectSessionsOpen: boolean; open: boolean }
type Snapshot = {
  draft: LinearDraft | null
  catalog: Catalog | null
  loading: boolean
  error: Failure | null
  inspection: { target: Target; result: Read<Preview> | null } | null
}

export interface LinearState extends Snapshot {
  links: ReturnType<typeof useLinearLinks>
  prefs: StackPrefs
  projects: Project[]
  pages: ReadonlyMap<string, ProjectPage>
  sessions: StackSessions
  togglePin(projectId: string): void
  toggleActive(): void
  select(projectId: string, issue?: IssueMatch): void
  retry(projectId: string): void
  lookup: OrbitBridge['linear']['lookup']
  mine: boolean
  working: boolean
  toggleFilter(name: 'mine' | 'working'): void
  refresh(): void
  inspect(target: Target): void
  invalidatePluginDrafts(source: string): void
  preparePluginDraft(request: Extract<import('../../shared/plugins/projects').ProjectNotice,{kind:'compose'}>): void
  openDraft(target: Target): void
  openProjectDraft(target: Selection): void
  followIssue(draft: IssueDraft, target: Target): void
  issueAt(target: Target): Issue | undefined
  hasLoaded(target: Selection): boolean
  restoreLauncher(target: Selection | Target): void
  isDraftOpen(draft: LinearDraft): boolean
  closeDraft(draft: LinearDraft): void
  accessLost(error: Failure): void
  uncertain?: Uncertain
  remember(draft: LinearDraft, launch: Uncertain): void
  received(draft: LinearDraft, requestId: string): void
  query: string
  search(query: string): void
  showAll(): void
  viewFor(projectId: string): SectionView & TreeView & { loaded: boolean }
  foldProject(projectId: string): void
  fold(projectId: string, id: string, expanded: boolean, onPath?: boolean): void
  showHistory(projectId: string, destinationId: string, open: boolean): void
  foldProjectSessions(projectId: string): void
  reveal(projectId: string, ids: Set<string>): void
  restoreScroll(): void
  scroller: RefObject<HTMLDivElement>
  settingsError: boolean
}

const empty = (): Snapshot => ({ draft: null, catalog: null, loading: true, error: null, inspection: null })
const defaults: StackPrefs = { pins: [], includeActive: true, all: false }

const projectKey = (s: Selection) => accountKey(s) + '.' + s.projectId
export const linearTargetKey = (at: Selection | Target) => projectKey(at) + ('issueId' in at ? '.' + at.issueId : '')

function preferences(raw: string | null): SectionView {
  const { folds, projectSessionsOpen, open } = stored(raw)
  const valid: Record<string, boolean> = {}
  if (isRecord(folds)) {
    for (const [id, open] of Object.entries(folds)) if (isUuid(id) && typeof open === 'boolean') valid[id] = open
  }
  return { folds: valid, revealed: new Set(), expandedHistory: new Set(),
    projectSessionsOpen: projectSessionsOpen !== false, open: open !== false }
}

export function usePluginReview(draft: LinearDraft, attempt: number) {
  const [choice, setChoice] = useState<{ provider: Provider; model: string }>()
  const recipient = useCallback((provider: Provider, model: string) => setChoice({ provider, model }), [])
  const review = useMemo(() => draft.source && choice
    ? { source: draft.source, approvalRevision: draft.approvalRevision, requestId: crypto.randomUUID(), ...choice }
    : undefined, [draft, choice, attempt])
  return { recipient: draft.source ? recipient : undefined, review }
}

export async function readPreview(bridge: OrbitBridge, at: Target, draft?: PluginReview): Promise<Read<Preview>> {
  const result = await read(draft ? bridge.linear.preview(at, draft) : bridge.linear.preview(at))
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

type IdentityPrefs = {
  account: string
  stack?: StackPrefs
  mine: boolean
  working: boolean
}

const defaultView = preferences(null)
const noSessions: StackSessions = { byProject: new Map(), totals: new Map(), active: new Set(), working: new Set() }
const noProjects: Project[] = []

export function useLinearProject(bridge: OrbitBridge, visible: boolean, readingThread = false, rows: OutsideRow[] = noRows,
  layout: BoardLayout = EMPTY_LAYOUT, now = Date.now()): LinearState {
  const [state, set] = useState(empty)
  const [accessLoss, setAccessLoss] = useState<{ failure: Failure }>()
  const [identity, setIdentity] = useState<IdentityPrefs>()
  const [views, setViews] = useState<Record<string, SectionView>>({})
  const [query, setQuery] = useState('')
  const [pendingJump, setPendingJump] = useState<{ projectId: string; issue: IssueMatch; follow?: IssueDraft }>()
  const drafts = useDrafts()
  // Invalidate delayed composer work immediately, including before the replacement render commits.
  const open = useRef<LinearDraft | null>(null)
  const isDraftOpen = useCallback((draft: LinearDraft) => open.current === draft, [])
  const [uncertain, setUncertain] = useState<Record<string, Uncertain>>({})
  const invalidatePluginDrafts = useCallback((source: string) => {
    const prefix = source + '.'
    for (const key of drafts.keys()) if (key.startsWith(prefix)) drafts.delete(key)
    setUncertain(old => Object.fromEntries(Object.entries(old).filter(([key]) => !key.startsWith(prefix))))
    if (open.current?.source === source) {
      open.current = null
      set(old => ({ ...old, draft: null }))
    }
  }, [drafts])
  useEffect(() => bridge.onChange(event => {
    if (event.kind === 'plugins') invalidatePluginDrafts(event.source)
  }), [bridge, invalidatePluginDrafts])
  const [settingsError, setSettingsError] = useState(false)
  const lookup = useCallback((scope: Scope, number: string) => read(bridge.linear.lookup(scope, number)), [bridge])
  const catalogRef = useRef<Catalog | null>(null)
  const preferenceAccount = useRef<string>()
  const preferencesRef = useRef<IdentityPrefs>()
  const generation = useRef(0)
  const inspected = useRef<{ target: Target; issue: Issue } | null>(null)
  const viewLoads = useRef(new Map<string, Promise<SectionView | undefined>>())
  const [viewRetry, setViewRetry] = useState(0)
  const failedSettings = useRef(new Set<string>())
  const preference = useCallback((key: string, ok: boolean) => {
    const catalog = catalogRef.current
    if (!catalog || !key.startsWith(accountKey(catalog.scope) + '.')) return
    if (ok) failedSettings.current.delete(key)
    else failedSettings.current.add(key)
    setSettingsError(failedSettings.current.size > 0)
  }, [])
  const save = useCallback((key: string, value: string) => {
    void bridge.settings.set(key, value).then(() => preference(key, true), () => preference(key, false))
  }, [bridge, preference])
  const get = useCallback((key: string) => bridge.settings.get(key).then(
    value => { preference(key, true); return value },
    () => { preference(key, false); return null },
  ), [bridge, preference])

  const loadView = useCallback((key: string) => {
    const cached = viewLoads.current.get(key)
    if (cached) return cached
    const name = key + '.view'
    const pending = bridge.settings.get(name).then(
      raw => { preference(name, true); return preferences(raw) },
      () => {
        if (viewLoads.current.get(key) === pending) viewLoads.current.delete(key)
        preference(name, false)
        return undefined
      },
    )
    viewLoads.current.set(key, pending)
    return pending
  }, [bridge, preference])

  const changeAccount = useCallback(() => {
    preferenceAccount.current = undefined
    preferencesRef.current = undefined
    inspected.current = null
    open.current = null
    viewLoads.current.clear()
    failedSettings.current.clear()
    setSettingsError(false)
    setIdentity(undefined)
    setViews({})
    setQuery('')
    setPendingJump(undefined)
  }, [])

  const clearCatalog = useCallback((error: Failure | null) => {
    generation.current++
    catalogRef.current = null
    changeAccount()
    set({ ...empty(), loading: false, error })
  }, [changeAccount])

  const verifyEditorAccount = useCallback((scope: Scope) => {
    const prior = catalogRef.current
    if (prior && accountKey(prior.scope) !== accountKey(scope)) clearCatalog(null)
  }, [clearCatalog])

  const fail = useCallback((error: Failure) => {
    // A verified account switch was already applied when installing the new catalog.
    if (error === projectPagesAccountChanged) return
    if (error.kind === 'transient') {
      set(old => ({ ...old, loading: false, error }))
    } else {
      clearCatalog(error)
      setAccessLoss({ failure: error })
    }
  }, [clearCatalog])

  const load = useCallback(async (retryPreferences = false) => {
    const request = ++generation.current
    const current = () => request === generation.current
    set(old => ({ ...old, loading: true, error: null }))
    const result = await read(bridge.linear.catalog())
    if (!current()) return
    if (result.kind !== 'ok') return fail(result)
    const catalog = result.value
    const account = accountKey(catalog.scope)
    const previous = catalogRef.current
    const switched = !!previous && accountKey(previous.scope) !== account
    if (switched) changeAccount()
    catalogRef.current = catalog
    const accessible = (target: Selection) => catalog.projects.some(project => project.id === target.projectId)
    if (inspected.current && !accessible(inspected.current.target)) inspected.current = null
    if (open.current && !accessible(open.current.target)) open.current = null
    set(old => ({ ...old, catalog, draft: open.current, inspection: inspected.current ? old.inspection : null }))
    const key = account + '.stack'
    if (preferenceAccount.current !== account || (retryPreferences && failedSettings.current.has(key))) {
      const [stack, mine, working] = await Promise.all([
        readStack(bridge.settings, catalog).then(prefs => {
          if (current()) preference(key, true)
          return prefs
        }, () => {
          if (current()) preference(key, false)
          return undefined
        }),
        get(account + '.mine'),
        get(account + '.working'),
      ])
      if (!current()) return
      preferenceAccount.current = account
      const next = { account, stack, mine: mine === 'true', working: working === 'true' }
      preferencesRef.current = next
      setIdentity(next)
    } else if (retryPreferences) {
      const prior = preferencesRef.current
      if (prior) {
        const readFilter = (name: 'mine' | 'working') => failedSettings.current.has(account + '.' + name)
          ? get(account + '.' + name).then(value => value === 'true') : Promise.resolve(prior[name])
        const [mine, working] = await Promise.all([readFilter('mine'), readFilter('working')])
        if (!current()) return
        const latest = preferencesRef.current!
        const next = { ...latest, mine, working }
        preferencesRef.current = next
        setIdentity(next)
      }
    }
    set(old => ({ ...old, loading: false }))
  }, [bridge, changeAccount, fail, get, preference])

  useEffect(() => {
    if (!visible) {
      inspected.current = null
      set(old => old.inspection ? { ...old, inspection: null } : old)
      if (!readingThread) {
        setViews(old => Object.fromEntries(Object.entries(old).map(([key, view]) => [
          key, { ...view, revealed: new Set<string>(), expandedHistory: new Set<string>() },
        ])))
      }
      return
    }
    void load()
    const timer = setInterval(() => void load(), 300_000)
    return () => {
      clearInterval(timer)
      generation.current++
    }
  }, [visible, readingThread, load])

  const { catalog } = state
  const account = catalog && accountKey(catalog.scope)
  const stack = useProjectPages(bridge, catalog, visible, fail)
  const scoped = account === identity?.account ? identity : undefined
  const prefs = useMemo(() => {
    if (!catalog || !scoped?.stack) return defaults
    const accessible = new Set(catalog.projects.map(project => project.id))
    return { ...scoped.stack, pins: scoped.stack.pins.filter(id => accessible.has(id)) }
  }, [catalog, scoped])
  const selected = useMemo(() => catalog ? pinnedProjects(catalog, prefs.pins) : noProjects, [catalog, prefs.pins])
  const { displayed, fresh, pinned } = useMemo(() => {
    const displayed: Issue[] = []
    const fresh: ProjectPage[] = []
    const pinned: Issue[] = []
    const pins = new Set(prefs.pins)
    for (const [id, page] of stack.pages) {
      displayed.push(...page.issues)
      if (!page.loading && !page.error) {
        fresh.push(page)
        if (pins.has(id)) pinned.push(...page.issues)
      }
    }
    return { displayed, fresh, pinned }
  }, [stack.pages, prefs.pins])
  const links = useLinearLinks(bridge, visible, rows, {
    catalog, issues: displayed, freshPages: fresh, pinnedIssues: pinned, pinnedProjects: selected, accessLoss,
  }, fail, verifyEditorAccount)
  const { scope, book, issues: matches } = links
  const sessions = useMemo(() => catalog ? stackSessions(catalog, rows, layout, now, { scope, book, issues: matches }) : noSessions,
    [catalog, rows, layout, now, scope, book, matches])
  const projects = useMemo(() => catalog && scoped ? visibleProjects(catalog.projects, prefs, sessions.active) : noProjects,
    [catalog, scoped, prefs, sessions.active])
  const included = projects.map(project => project.id).join(',')
  const { setIncluded } = stack
  useLayoutEffect(() => setIncluded(included ? included.split(',') : []), [account, included, setIncluded])

  const duplicateIds = useMemo(() => {
    const seen = new Set<string>()
    const duplicate = new Set<string>()
    for (const issue of displayed) {
      if (seen.has(issue.id)) duplicate.add(issue.id)
      seen.add(issue.id)
    }
    return duplicate
  }, [displayed])
  // A verified owner takes precedence over any cached row, even when its destination did not load.
  const pages = useMemo(() => new Map([...stack.pages].map(([id, page]) => {
    const issues = page.issues.filter(issue => links.verified.has(issue.id)
      ? links.verified.get(issue.id)?.projectId === id
      : !duplicateIds.has(issue.id))
    return [id, issues.length === page.issues.length ? page : { ...page, issues }]
  })), [stack.pages, links.verified, duplicateIds])
  const issueAt = (at: Target) => account === accountKey(at) ? pages.get(at.projectId)?.issues.find(row => row.id === at.issueId) : undefined
  const hasLoaded = (at: Selection) => account === accountKey(at) && !!pages.get(at.projectId)?.updatedAt
  const oldInspection = inspected.current
  const after = oldInspection && issueAt(oldInspection.target)
  const inspection = oldInspection && after && keep(oldInspection.issue, after) === oldInspection.issue ? state.inspection : null
  useLayoutEffect(() => {
    if (oldInspection && !inspection && inspected.current === oldInspection) inspected.current = null
  }, [inspection, oldInspection])

  const searchTerm = query.trim().toLowerCase()
  const { scroller, restoreScroll, resetSearchScroll, jumpTo } = useStackScroll(
    account && account + '.stackScroll', visible, searchTerm, get, save,
  )
  useEffect(() => {
    if (!account || !included) return
    let current = true
    for (const id of included.split(',')) {
      void loadView(account + '.' + id).then(view => {
        if (!view || !current || !catalogRef.current || accountKey(catalogRef.current.scope) !== account) return
        setViews(old => old[id] ? old : { ...old, [id]: view })
      })
    }
    return () => { current = false }
  }, [account, included, loadView, viewRetry])

  useLayoutEffect(() => {
    if (!pendingJump) return
    const { issue, projectId, follow } = pendingJump
    const page = pages.get(projectId)
    if (!page?.updatedAt || page.loading || !views[projectId]) return
    if (follow && !isDraftOpen(follow)) {
      setPendingJump(undefined)
      return
    }
    const destination = page.issues.find(row => row.id === issue.id)
    if (destination) {
      if (follow) {
        open.current = { ...follow, target: { ...follow.target, projectId }, issue: destination }
        set(old => ({ ...old, draft: open.current }))
      }
      jumpTo(projectId, issue.id)
      setViews(old => {
        const next = { ...old, [projectId]: { ...old[projectId]!, jump: { id: issue.id } } }
        for (const [id, view] of Object.entries(old)) {
          if (id !== projectId && view.jump) next[id] = { ...view, jump: undefined }
        }
        return next
      })
    } else if (!page.error && !duplicateIds.has(issue.id)) {
      set(old => ({ ...old, error: { kind: 'transient', message: issue.key + ' is no longer in this project.' } }))
    } else return
    setPendingJump(undefined)
  }, [pendingJump, pages, views, duplicateIds, isDraftOpen, jumpTo])

  function restoreLauncher(at: Selection | Target) {
    const el = scroller.current
    const control = el?.querySelector<HTMLButtonElement>(`[data-linear-launcher="${linearTargetKey(at)}"]`)
      ?? el?.closest('[data-linear-projects]')?.querySelector<HTMLButtonElement>('[data-linear-picker-trigger]')
    control?.focus({ preventScroll: true })
  }

  async function inspect(at: Target) {
    const issue = issueAt(at)
    if (!issue) return
    if (inspected.current && linearTargetKey(inspected.current.target) === linearTargetKey(at) &&
      state.inspection?.result?.kind !== 'transient') {
      inspected.current = null
      set(old => ({ ...old, inspection: null }))
      return
    }
    const target = { ...at }
    const request = { target, issue }
    inspected.current = request
    set(old => ({ ...old, inspection: { target, result: null } }))
    let result = await readPreview(bridge, target)
    if (request !== inspected.current) return
    if (result.kind === 'denied' || result.kind === 'unavailable') return fail(result)
    if (result.kind === 'ok' && result.value.review.target.projectId !== target.projectId) {
      result = { kind: 'transient', message: 'This issue moved. Refresh the project.' }
    }
    set(old => old.inspection?.target === target ? { ...old, inspection: { target, result } } : old)
  }

  function showDraft(draft: LinearDraft | null) {
    open.current = draft
    set(old => ({ ...old, draft }))
  }

  function updatePrefs(change: (prior: StackPrefs) => StackPrefs, verifiedCatalog = catalog) {
    const prior = preferencesRef.current
    if (!verifiedCatalog || !prior?.stack || prior.account !== accountKey(verifiedCatalog.scope)) return
    const stack = change(prior.stack)
    if (stack === prior.stack) return
    const next = { ...prior, stack }
    preferencesRef.current = next
    setIdentity(next)
    void writeStack(bridge.settings, verifiedCatalog, stack).then(
      () => preference(prior.account + '.stack', true), () => preference(prior.account + '.stack', false),
    )
  }

  function togglePin(projectId: string) {
    if (!catalog?.projects.some(project => project.id === projectId)) return
    updatePrefs(old => ({ ...old, pins: old.pins.includes(projectId)
      ? old.pins.filter(id => id !== projectId) : [...old.pins, projectId] }))
  }

  function changeView(projectId: string, change: Partial<SectionView>) {
    const prior = views[projectId]
    if (!account || !prior) return
    const view = { ...prior, ...change }
    const { folds, open, projectSessionsOpen } = view
    save(account + '.' + projectId + '.view', JSON.stringify({ folds, open, projectSessionsOpen }))
    setViews(old => ({ ...old, [projectId]: view }))
  }

  const reveal = useCallback((projectId: string, revealed: Set<string>) => setViews(old => {
    // Let persisted folds arrive before recording activity-driven expansion.
    const view = old[projectId]
    if (!view || revealed.size <= view.revealed.size) return old
    return { ...old, [projectId]: { ...view, revealed } }
  }), [])

  const showHistory = useCallback((projectId: string, destinationId: string, open: boolean) => setViews(old => {
    const view = old[projectId]
    if (!view || view.expandedHistory.has(destinationId) === open) return old
    const expandedHistory = new Set(view.expandedHistory)
    if (open) expandedHistory.add(destinationId)
    else expandedHistory.delete(destinationId)
    return { ...old, [projectId]: { ...view, expandedHistory } }
  }), [])

  function select(projectId: string, issue?: IssueMatch, follow?: IssueDraft, verifiedCatalog = catalog) {
    if (!verifiedCatalog?.projects.some(project => project.id === projectId)) return
    if (!issue) return togglePin(projectId)
    if (issue.projectId !== projectId || !preferencesRef.current?.stack) return
    links.confirmIssue(issue, catalog?.projects.some(project => project.id === projectId) ? catalog : verifiedCatalog)
    const previous = matches.get(issue.id)
    const destination = pages.get(projectId)
    const moved = follow || (previous && previous.projectId !== projectId)
    if (moved || !destination?.issues.some(row => row.id === issue.id && row.key === issue.key)) stack.reload(projectId)
    updatePrefs(old => old.pins.includes(projectId) ? old : { ...old, pins: [...old.pins, projectId] }, verifiedCatalog)
    inspected.current = null
    set(old => ({ ...old, inspection: null, error: null }))
    setQuery('')
    setPendingJump({ projectId, issue, follow })
  }

  const canOpen = (target: Selection) => catalog && account === accountKey(target)
    && catalog.projects.some(project => project.id === target.projectId)

  return {
    ...state, inspection, prefs, projects, pages, sessions, links, scroller, restoreScroll, settingsError,
    inspect, reveal, accessLost: fail, lookup, issueAt, hasLoaded, restoreLauncher, isDraftOpen, togglePin, select,
    retry: stack.retry, query, mine: !!scoped?.mine, working: !!scoped?.working,
    toggleFilter: name => {
      const prior = preferencesRef.current
      if (!account || prior?.account !== account) return
      const next = { ...prior, [name]: !prior[name] }
      preferencesRef.current = next
      setIdentity(next)
      save(account + '.' + name, String(next[name]))
    },
    invalidatePluginDrafts,
    preparePluginDraft: ({source,approvalRevision,scope,issue,project}) => {
      if (open.current?.source) return
      const at = { ...scope, projectId: project.id }
      const key = source + '.' + approvalRevision + '.' + accountKey(scope) + '.' + (issue?.id ?? project.id)
      const message = draftFor(drafts, key)
      if (issue) {
        const target = { ...at, issueId:issue.id }
        showDraft({kind:'issue', source, approvalRevision, key, target, launcher:target, issue, message})
      } else showDraft({kind:'project', source, approvalRevision, key, target:at, message})
    },
    openDraft: at => {
      const issue = issueAt(at)
      if (!canOpen(at) || !issue) return
      const key = accountKey(at) + '.' + at.issueId
      const target = { ...at }
      showDraft({ kind: 'issue', key, target, launcher: target, issue, message: draftFor(drafts, key) })
    },
    openProjectDraft: at => {
      if (!canOpen(at)) return
      const key = projectKey(at) + '.project-draft'
      showDraft({ kind: 'project', key, target: { ...at }, message: draftFor(drafts, key) })
    },
    followIssue: async (draft, at) => {
      if (!isDraftOpen(draft) || accountKey(draft.target) !== accountKey(at)
        || draft.target.issueId !== at.issueId || draft.target.projectId === at.projectId) return
      if (draft.source) {
        // The new composer verifies the moved destination with a new, source-bound review.
        showDraft({ ...draft, target: at, issue: { ...draft.issue, projectId: at.projectId } })
        return
      }
      const request = generation.current
      const result = await read(bridge.linear.catalog())
      if (!isDraftOpen(draft) || generation.current !== request) return
      if (result.kind !== 'ok') return fail(result)
      if (accountKey(result.value.scope) !== accountKey(at) || !result.value.projects.some(project => project.id === at.projectId)) {
        return fail({ kind: 'denied', message: 'The destination project is no longer accessible.' })
      }
      // Restore the destination folds before revealing the issue. The originating draft can close during this read.
      await loadView(projectKey(at))
      if (!isDraftOpen(draft) || generation.current !== request) return
      const verified = result.value
      if (!catalog?.projects.some(project => project.id === at.projectId)) {
        catalogRef.current = verified
        set(old => ({ ...old, catalog: verified }))
      }
      const issue = matches.get(at.issueId) ?? draft.issue
      select(at.projectId, { ...issue, projectId: at.projectId }, draft, verified)
    },
    closeDraft: draft => {
      if (!isDraftOpen(draft)) return
      showDraft(null)
      if (!draft.source) restoreLauncher(draft.kind === 'issue' ? draft.launcher : draft.target)
    },
    uncertain: state.draft ? uncertain[state.draft.key] : undefined,
    remember: ({ key, source }, launch) => {
      if (source && !drafts.has(key)) return
      setUncertain(old => old[key] ? old : { ...old, [key]: launch })
    },
    received: ({ key }, requestId) => setUncertain(old => {
      if (old[key]?.request.requestId !== requestId) return old
      const next = { ...old }
      delete next[key]
      return next
    }),
    refresh: () => {
      setViewRetry(n => n + 1)
      void load(true)
    },
    search: query => {
      if (query.trim().toLowerCase() !== searchTerm) resetSearchScroll()
      setQuery(query)
    },
    toggleActive: () => updatePrefs(old => ({ ...old, includeActive: !old.includeActive })),
    showAll: () => updatePrefs(old => ({ ...old, all: !old.all })),
    viewFor: id => ({ ...(views[id] ?? defaultView), loaded: !!views[id], all: prefs.all, query }),
    foldProject: id => changeView(id, { open: !views[id]?.open && !views[id]?.jump, jump: undefined }),
    fold: (projectId, id, expanded, onPath) => {
      const view = views[projectId] ?? defaultView
      changeView(projectId, { folds: { ...view.folds, [id]: expanded }, ...(onPath && { jump: undefined }) })
    },
    foldProjectSessions: id => changeView(id, { projectSessionsOpen: views[id]?.projectSessionsOpen === false }),
    showHistory,
  }
}
