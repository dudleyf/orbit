import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Catalog, Issue, IssueMatch, LinkSave, LinkSnapshot, Read, Scope } from '../../shared/linear'
import { candidateMatches, isLinkRoot, linkCandidates, type Candidates, type LinkBook, type LinkEdit } from '../../shared/linearLinks'
import type { OrbitBridge, OutsideRow } from '../../shared/types'
import { discovery, read, resolver, withLaunchLinks, type Resolved } from './linkDiscovery'

type Failure = Exclude<Read<never>, { kind: 'ok' }>
type Project = { catalog: Catalog | null; issues: Issue[]; loading: boolean }
const stale: Failure = { kind: 'transient', message: 'The Linear links changed. Refresh and try again.' }
const empty: LinkBook = { entries: {}, blocked: [] }
const noIssues: Issue[] = []
const noMatches: Resolved = new Map()

function sameAccount(a: Scope, b: Scope) {
  return a.workspaceId === b.workspaceId && a.userId === b.userId
}

export function useLinearLinks(bridge: OrbitBridge, visible: boolean, rows: OutsideRow[], project: Project,
  accessLost: (error: Failure) => void) {
  const { catalog } = project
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

  const fail = useCallback((failure: Failure) => {
    setError(failure)
    if (failure.kind !== 'transient') {
      setSnapshot(null)
      setVerifiedProjects(null)
      setMatches(undefined)
      accessLost(failure)
    }
  }, [accessLost])

  const refresh = useCallback(async (at?: Scope) => {
    const request = ++generation.current
    setLoading(true)
    setError(null)
    const result = await read(bridge.linear.links(at))
    if (request !== generation.current) return
    setLoading(false)
    if (result.kind !== 'ok') return fail(result)
    if (at && !sameAccount(at, result.value.scope)) return fail({ kind: 'denied', message: 'The Linear account changed.' })
    setCheckingHome(false)
    setVerifiedProjects(previous => previous && sameAccount(previous.scope, result.value.scope) ? previous : null)
    setSnapshot({ ...result.value, scope: { ...result.value.scope }, catalog: visible ? catalog : null })
  }, [bridge, fail, visible, catalog])

  // A project visit verifies its own account. Home only starts a read on an explicit request to edit.
  useLayoutEffect(() => {
    generation.current++
    setLoading(false)
    // Reopening the tab starts a new catalog read. The previous one predates any edits made on Home.
    if (!visible) dormant.current = catalog
    if (homeEditor) {
      void refresh()
    } else if (visible && (!catalog || catalog !== dormant.current)) {
      setVerifiedProjects(catalog)
      if (!catalog) {
        setSnapshot(null)
      } else if (!catalog.book) {
        setSnapshot(null)
        if (needsBook) void refresh(catalog.scope)
      } else {
        setError(null)
        setSnapshot({ scope: catalog.scope, workspaceSlug: catalog.workspaceSlug ?? null, book: catalog.book, catalog })
      }
    }
    return () => { generation.current++ }
  }, [catalog, homeEditor, refresh, visible, needsBook])

  useEffect(() => {
    if (!editorScope || (!visible && !homeEditor)) return
    return bridge.onChange(event => {
      // Our own write returns the full book. Other windows and native session rekeys invalidate it.
      if ((event.kind === 'linearLinks' && !writing.current) || (event.kind === 'board' && event.rekey)) void refresh(editorScope)
    })
  }, [bridge, editorScope, visible, homeEditor, refresh])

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
  const candidates = useMemo(() => active ? linkCandidates(rows, workspaceSlug) : new Map<string, Candidates>(),
    [rows, active, workspaceSlug])
  const currentCandidates = useRef(candidates)
  useLayoutEffect(() => { currentCandidates.current = candidates }, [candidates])
  // Main can see a rename before the board update arrives. Pause just that evidence until the board catches up.
  const [conflicts, setConflicts] = useState<LinkEdit[]>([])
  useEffect(() => {
    const pending = conflicts.filter(edit => candidateMatches(edit, candidates))
    if (pending.length !== conflicts.length) setConflicts(pending)
  }, [candidates, conflicts])
  const loaded = scope && catalog && snapshot?.catalog === catalog ? project.issues : noIssues
  // A fresh issues page can move or rename an issue. Do not reuse a prior page's answers or misses.
  const resolve = useMemo(() => scope && resolver(bridge, scope), [bridge, scope, loaded, catalog])
  const [matches, setMatches] = useState<{
    scope: typeof scope; resolve: typeof resolve; data: Resolved; projectless: Map<string, string>
  }>()
  const resolved = matches && matches.resolve === resolve ? matches.data : noMatches
  // Only Home badges may reuse a key while access is rechecked. The picker needs a fresh issue.
  const labels = !visible && scope && matches?.scope && sameAccount(scope, matches.scope) ? matches.projectless : undefined
  const remember = useCallback((data: Resolved) => {
    const projectless = new Map(labels)
    for (const [id, issue] of data) {
      if (issue?.projectId === null) projectless.set(issue.id, issue.key)
      else projectless.delete(id)
    }
    setMatches({ scope, resolve, data, projectless })
  }, [scope, resolve, labels])
  const plan = useMemo(() => discovery(book, candidates, loaded, resolved, visible, editing?.cardKey, conflicts, labels),
    [book, candidates, loaded, resolved, visible, editing, conflicts, labels])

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
      if (result.kind === 'ok') void refresh(snapshot.scope)
      if (result.kind === 'ok' || result.kind === 'transient') return stale
    }
    if (result.kind === 'ok') {
      setSnapshot({ ...snapshot, book: result.value })
      setError(null)
    } else fail(result)
    return result
  }, [bridge, snapshot, fail, refresh])

  useEffect(() => {
    if (!active || !resolve || error || loading || saving || writing.current || (visible && project.loading)) return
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
      remember(new Map([...resolved, ...result.value]))
    })
    return () => { current = false }
  }, [active, resolve, error, loading, saving, visible, project.loading, plan, resolved, remember, fail, write])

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
      const data = new Map(resolved)
      for (const issue of selected) if (issue.id === edit.primary || edit.related.includes(issue.id)) data.set(issue.id, issue)
      remember(data)
    }
    return result
  }

  return {
    scope: editorScope, workspaceSlug, book, issues: plan.issues, homeLabels: labels, candidates, error, loading, saving, editing, save, accessLost: fail,
    projectCatalog, projectNames, loadProjects, rememberProjects,
    openLinks: (row: OutsideRow) => {
      if (!isLinkRoot(row)) return
      setCheckingHome(!visible)
      setEditing(row)
    },
    closeLinks: () => setEditing(null),
    retry: () => refresh(visible ? catalog?.scope : editorScope),
  }
}

export type LinearLinks = ReturnType<typeof useLinearLinks>
