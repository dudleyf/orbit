import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Catalog, Issue, IssueMatch, LinkSave, LinkSnapshot, Read, Scope } from '../../shared/linear'
import { candidateMatches, isLinkRoot, linkCandidates, type Candidates, type LinkBook, type LinkEdit } from '../../shared/linearLinks'
import type { OrbitBridge, OutsideRow } from '../../shared/types'
import { discovery, read, resolver, withLaunchLinks, type CheckedPages, type FreshPage, type Resolved } from './linkDiscovery'

type Failure = Exclude<Read<never>, { kind: 'ok' }>
type Project = {
  catalog: Catalog | null; issues: Issue[]; freshPages: FreshPage[]; pinnedIssues: Issue[]; pinnedProjects?: Catalog['projects']
  accessLoss?: { failure: Failure }
}
type ConfirmedLocation = { catalog: Catalog; issue: IssueMatch }
const stale: Failure = { kind: 'transient', message: 'The Linear links changed. Refresh and try again.' }
const empty: LinkBook = { entries: {}, blocked: [] }
const noIssues: Issue[] = []
const noPages: FreshPage[] = []
const noMatches: Resolved = new Map()

function sameAccount(a: Scope, b: Scope) {
  return a.workspaceId === b.workspaceId && a.userId === b.userId
}

export function useLinearLinks(bridge: OrbitBridge, visible: boolean, rows: OutsideRow[], project: Project,
  accessLost: (error: Failure) => void, verifyEditorAccount?: (scope: Scope) => void) {
  const { catalog, accessLoss } = project
  const [snapshot, setSnapshot] = useState<(LinkSnapshot & { catalog: Catalog | null }) | null>(null)
  const [verifiedProjects, setVerifiedProjects] = useState<Catalog | null>(null)
  const [editing, setEditing] = useState<OutsideRow | null>(null)
  const [checkingHome, setCheckingHome] = useState(false)
  const [error, setError] = useState<Failure | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const writing = useRef<Promise<LinkSave>>()
  const generation = useRef(0)
  const projectRead = useRef(0)
  const dormant = useRef<Catalog | null>(null)
  const currentScope = useRef<Scope>()
  const scope = snapshot?.scope
  const homeEditor = !visible && editing
  const editorScope = homeEditor && checkingHome ? undefined : scope
  const needsBook = !!catalog && !catalog.book && rows.length > 0

  const clear = useCallback((failure: Failure) => {
    generation.current++
    projectRead.current++
    currentScope.current = undefined
    setLoading(false)
    setError(failure)
    setSnapshot(null)
    setVerifiedProjects(null)
    setMatches(undefined)
  }, [])

  const fail = useCallback((failure: Failure) => {
    if (failure.kind === 'transient') setError(failure)
    else {
      clear(failure)
      accessLost(failure)
    }
  }, [clear, accessLost])

  useLayoutEffect(() => {
    if (accessLoss) clear(accessLoss.failure)
  }, [accessLoss, clear])

  const refresh = useCallback(async (at?: Scope, forCatalog: Catalog | null = null) => {
    const request = ++generation.current
    setLoading(true)
    setError(null)
    const result = await read(bridge.linear.links(at))
    if (request !== generation.current) return
    setLoading(false)
    if (result.kind !== 'ok') return fail(result)
    if (at && !sameAccount(at, result.value.scope)) return fail({ kind: 'denied', message: 'The Linear account changed.' })
    if (!at) verifyEditorAccount?.(result.value.scope)
    setCheckingHome(false)
    setVerifiedProjects(previous => previous && sameAccount(previous.scope, result.value.scope) ? previous : null)
    setMatches(previous => previous?.scope && sameAccount(previous.scope, result.value.scope) ? previous : undefined)
    setSnapshot({ ...result.value, scope: { ...result.value.scope }, catalog: forCatalog })
  }, [bridge, fail, verifyEditorAccount])

  // Home only starts a read on an explicit request to edit.
  useLayoutEffect(() => {
    if (!homeEditor) return
    void refresh()
    return () => {
      generation.current++
      setLoading(false)
    }
  }, [homeEditor, refresh])

  useLayoutEffect(() => {
    // Reopening the tab starts a new catalog read. The previous one predates any edits made on Home.
    if (!visible) {
      dormant.current = catalog
      return
    }
    if (!catalog || catalog !== dormant.current) {
      setVerifiedProjects(catalog)
      setMatches(previous => catalog && previous?.scope && sameAccount(previous.scope, catalog.scope) ? previous : undefined)
      if (!catalog) {
        setSnapshot(null)
      } else if (!catalog.book) {
        setSnapshot(previous => previous && sameAccount(previous.scope, catalog.scope) ? { ...previous, catalog } : null)
        if (needsBook) void refresh(catalog.scope, catalog)
      } else {
        setError(null)
        setSnapshot({ scope: catalog.scope, workspaceSlug: catalog.workspaceSlug ?? null, book: catalog.book, catalog })
      }
    }
    return () => {
      generation.current++
      setLoading(false)
    }
  }, [catalog, refresh, visible, needsBook])

  useEffect(() => {
    if (!editorScope || (!visible && !homeEditor)) return
    return bridge.onChange(event => {
      // Our own write returns the full book. Other windows and native session rekeys invalidate it.
      if ((event.kind === 'linearLinks' && !writing.current) || (event.kind === 'board' && event.rekey)) void refresh(editorScope, visible ? catalog : null)
    })
  }, [bridge, editorScope, visible, homeEditor, refresh, catalog])

  const book = useMemo(() => snapshot ? withLaunchLinks(snapshot.book, snapshot.scope, rows) : empty, [snapshot, rows])
  const workspaceSlug = snapshot?.workspaceSlug ?? null
  const active = !!editorScope && (visible ? !!catalog && catalog !== dormant.current && snapshot?.catalog === catalog : !!homeEditor)
  useLayoutEffect(() => {
    currentScope.current = active ? scope : undefined
    return () => { currentScope.current = undefined }
  }, [scope, active])
  const loadProjects = useCallback(async (at: Scope): Promise<Read<Catalog>> => {
    const request = projectRead.current
    const result = await read(bridge.linear.catalog())
    if (request !== projectRead.current) return stale
    if (result.kind === 'ok' && !sameAccount(at, result.value.scope)) {
      return { kind: 'denied', message: 'The Linear account changed.' }
    }
    return result
  }, [bridge])
  const rememberProjects = useCallback((verified: Catalog) => {
    if (currentScope.current && sameAccount(currentScope.current, verified.scope)) setVerifiedProjects(verified)
  }, [])
  const projectCatalog = scope && verifiedProjects && sameAccount(scope, verifiedProjects.scope) ? verifiedProjects : null
  const projectNames = useMemo(() => new Map(projectCatalog?.projects.map(({ id, name }) => [id, name])), [projectCatalog])
  const pinnedProjects = visible ? project.pinnedProjects : undefined
  const candidates = useMemo(() => active ? linkCandidates(rows, workspaceSlug, pinnedProjects) : new Map<string, Candidates>(),
    [rows, active, workspaceSlug, pinnedProjects])
  const currentCandidates = useRef(candidates)
  useLayoutEffect(() => { currentCandidates.current = candidates }, [candidates])
  // Main can see a rename before the board update arrives. Pause just that evidence until the board catches up.
  const [conflicts, setConflicts] = useState<LinkEdit[]>([])
  useEffect(() => {
    const pending = conflicts.filter(edit => candidateMatches(edit, candidates))
    if (pending.length !== conflicts.length) setConflicts(pending)
  }, [candidates, conflicts])
  const verifiedPage = !!scope && !!catalog && snapshot?.catalog === catalog
  const displayed = verifiedPage ? project.issues : noIssues
  const pinned = verifiedPage ? project.pinnedIssues : noIssues
  const fresh = verifiedPage ? project.freshPages : noPages
  const revision = useRef(0)
  const resolve = useMemo(() => scope && resolver(bridge, scope, () => revision.current), [bridge, scope, catalog])
  const checked = useMemo<CheckedPages>(() => new WeakMap(), [resolve])
  // The version belongs to the actual connector request, including for consumers sharing it.
  const decisions = useMemo(() => new Map<string, number>(), [scope?.workspaceId, scope?.userId])
  const [matches, setMatches] = useState<{
    scope: Scope; resolve: typeof resolve; data: Resolved; verified: Resolved; home: Map<string, IssueMatch>
    confirmed?: { catalog: Catalog; issues: Resolved }
  }>()
  const retained = scope && matches?.scope && sameAccount(scope, matches.scope) ? matches : undefined
  const confirmed = visible && retained?.confirmed?.catalog === catalog ? retained.confirmed.issues : undefined
  const resolved = useMemo(() => {
    const latest = retained?.resolve === resolve ? retained?.data ?? noMatches : noMatches
    return confirmed ? new Map([...latest, ...confirmed]) : latest
  }, [retained, resolve, confirmed])
  const cached = retained?.home
  const verified = retained?.verified ?? noMatches
  const homeIssues = useMemo(() => {
    if (visible || !scope) return undefined
    const page = catalog && sameAccount(scope, catalog.scope) ? project.issues : noIssues
    const known = new Map<string, IssueMatch>(page.filter(issue => verified.get(issue.id) !== null).map(issue => [issue.id, issue]))
    for (const [id, issue] of cached ?? []) known.set(id, issue)
    return known
  }, [visible, scope, catalog, project.issues, cached, verified])
  const labels = useMemo(() => cached && new Map(
    [...cached].filter(([, issue]) => issue.projectId === null).map(([id, issue]) => [id, issue.key]),
  ), [cached])
  const remember = useCallback((data: Resolved, { location, started }: {
    location?: ConfirmedLocation; started?: Map<string, number>
  } = {}) => {
    if (!scope || (location && !sameAccount(scope, location.catalog.scope))) return
    const incoming: Resolved = new Map()
    const explicit = started ? undefined : ++revision.current
    for (const [id, issue] of data) {
      if (explicit !== undefined) {
        decisions.set(id, explicit)
      } else {
        const newer = Math.max(decisions.get(id) ?? 0, decisions.get(issue?.id ?? id) ?? 0)
        if (newer > (started?.get(id) ?? 0)) continue
      }
      incoming.set(id, issue)
      if (issue && !data.has(issue.id)) incoming.set(issue.id, issue)
    }
    // A response reconciles the fresh pages seen by its consumer. A newly loaded page can disagree again.
    for (const page of fresh) {
      const seen = checked.get(page) ?? new Set<string>()
      for (const issue of page.issues) if (incoming.has(issue.id)) seen.add(issue.id)
      checked.set(page, seen)
    }
    setMatches(old => {
      const prior = old && sameAccount(scope, old.scope) ? old : undefined
      const latest = prior?.resolve === resolve ? new Map(prior?.data) : new Map<string, IssueMatch | null>()
      const home = new Map(prior?.home)
      const verified = new Map(prior?.verified)
      let confirmed = prior?.confirmed
      if (location) {
        const issues = new Map(confirmed?.catalog === location.catalog ? confirmed.issues : undefined)
        issues.set(location.issue.id, location.issue)
        confirmed = { catalog: location.catalog, issues }
      } else if (confirmed) {
        // A later read can supersede a picker result. Older replies were filtered above.
        const issues = new Map(confirmed.issues)
        for (const [id, issue] of incoming) {
          if (!issues.has(id)) continue
          if (started) issues.delete(id)
          else issues.set(id, issue)
        }
        confirmed = { ...confirmed, issues }
      }
      for (const [id, issue] of incoming) {
        latest.set(id, issue)
        verified.set(id, issue)
        if (issue?.id === id) home.set(id, issue)
        else if (!issue) home.delete(id)
      }
      return { scope, resolve, data: latest, home, verified, confirmed }
    })
  }, [scope, resolve, fresh, checked, decisions])
  const plan = useMemo(() => discovery(book, candidates, { displayed, fresh, pinned, checked }, resolved, visible,
    editing?.cardKey, conflicts, labels, visible ? verified : resolved),
    [book, candidates, displayed, fresh, pinned, resolved, visible, editing, conflicts, labels, verified, checked])

  const write = useCallback(async (edits: LinkEdit[]): Promise<LinkSave> => {
    if (!snapshot || currentScope.current !== snapshot.scope || writing.current) return stale
    const request = ++generation.current
    setSaving(true)
    const pending = Promise.resolve().then(() => request === generation.current ? read(bridge.linear.saveLinks(snapshot.scope, edits)) : stale)
    writing.current = pending
    const result = await pending
    writing.current = undefined
    setSaving(false)
    if (request !== generation.current) return stale
    if (result.kind === 'projectUnavailable') {
      projectRead.current++
      const missing = new Set(result.projectIds)
      setVerifiedProjects(previous => previous && {
        ...previous, projects: previous.projects.filter(project => !missing.has(project.id.toLowerCase())),
      })
      return result
    }
    if (result.kind === 'transient' && result.candidateConflicts?.length) {
      const changed = new Set(result.candidateConflicts)
      setConflicts(previous => [...previous, ...edits.filter(edit => changed.has(edit.cardKey))])
      return result
    }
    if (edits.some(edit => !candidateMatches(edit, currentCandidates.current))) {
      // A late success may already have committed before a rename. Trust the current book in that case.
      if (result.kind === 'ok') void refresh(snapshot.scope, snapshot.catalog)
      if (result.kind === 'ok' || result.kind === 'transient') return stale
    }
    if (result.kind === 'ok') {
      setSnapshot({ ...snapshot, book: result.value })
      setError(null)
    } else fail(result)
    return result
  }, [bridge, snapshot, fail, refresh])

  useEffect(() => {
    if (!active || !resolve || error || loading || saving || writing.current) return
    if (plan.edits.length) {
      void write(plan.edits)
      return
    }
    if (!plan.ids.length) return
    const request = generation.current
    let current = true
    void resolve(plan.ids).then(result => {
      if (!current || request !== generation.current) return
      if (result.kind !== 'ok') return fail(result)
      remember(result.value.data, { started: result.value.started })
    })
    return () => { current = false }
  }, [active, resolve, error, loading, saving, plan, resolved, remember, fail, write, visible])

  async function save(edit: Omit<LinkEdit, 'source' | 'candidate'>, selected: IssueMatch[] = []): Promise<LinkSave> {
    // If inference was already committing, let this explicit choice replace that inference at its new revision.
    if (writing.current) {
      const request = generation.current
      const prior = await writing.current
      if (generation.current !== request || (prior.kind !== 'ok' && !(prior.kind === 'transient' && prior.candidateConflicts?.length))) return stale
      const previous = prior.kind === 'ok' && prior.value.entries[edit.cardKey]
      if (previous && previous.source !== 'manual' && previous.source !== 'launch' && !edit.expectedRevision) {
        edit = { ...edit, expectedRevision: previous.revision }
      }
    }
    const result = await write([{ ...edit, source: 'manual' }])
    if (result.kind === 'ok' && selected.length) {
      // Keep the editor's verified choices available on Home, including issues without a project.
      const data: Resolved = new Map()
      for (const issue of selected) if (issue.id === edit.primary || edit.related.includes(issue.id)) data.set(issue.id, issue)
      if (data.size) remember(data)
    }
    return result
  }

  return {
    scope: editorScope, workspaceSlug, book, issues: plan.issues, verified, homeLabels: labels, homeIssues, candidates, error, loading, saving, editing, save, accessLost: fail,
    confirmIssue: (issue: IssueMatch, catalog: Catalog) => remember(new Map([[issue.id, issue]]), { location: { catalog, issue } }),
    resolvingIssues: active && !error && plan.ids.length > 0, projectCatalog, projectNames, loadProjects, rememberProjects,
    openLinks: (row: OutsideRow) => {
      if (!isLinkRoot(row)) return
      setCheckingHome(!visible)
      setEditing(row)
    },
    closeLinks: () => setEditing(null),
    retry: () => refresh(visible ? catalog?.scope : editorScope, visible ? catalog : null),
  }
}

export type LinearLinks = ReturnType<typeof useLinearLinks>
