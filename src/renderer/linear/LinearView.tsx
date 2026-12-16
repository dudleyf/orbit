import { Button, InputControlItem, Search, Text, VisuallyHidden } from '@orbit/design-system'
import { RefreshCw, X } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, type JSX } from 'react'
import type { SessionFamily } from '../../shared/outside'
import type { OutsideRow } from '../../shared/types'
import { ProjectPicker } from './ProjectPicker'
import { findProjectMatch, ProjectSection } from './ProjectSection'
import { linearTargetKey, type LinearState } from './useLinearProject'
import styles from './LinearView.module.css'

const searchLabel = 'Search projects, issues and sessions'

export type LinearViewProps = {
  state: LinearState
  now: number
  onView(row: OutsideRow, family?: SessionFamily): void
}

export function LinearView({ state, now, onView }: LinearViewProps): JSX.Element {
  const { catalog, projects, prefs, sessions, pages, query, loading, error, restoreScroll } = state
  const projectSessions = sessions.byProject
  const linkedIssues = state.links.issues
  const stack = useRef<HTMLDivElement>(null)
  useLayoutEffect(restoreScroll)
  useLayoutEffect(() => {
    if (!stack.current || !state.scroller.current) return
    const observer = new ResizeObserver(restoreScroll)
    observer.observe(stack.current)
    observer.observe(state.scroller.current)
    return () => observer.disconnect()
  }, [restoreScroll, state.scroller])
  const searchTerm = query.trim().toLowerCase()
  const matching = useMemo(() => projects.flatMap(project => {
    const match = findProjectMatch(project.name, pages.get(project.id)?.issues, projectSessions.get(project.id), linkedIssues, searchTerm)
    return match ? [{ project, match }] : []
  }), [projects, pages, projectSessions, linkedIssues, searchTerm])
  let working = 0
  let waiting = 0
  let pinned = 0
  for (const { id } of projects) {
    if (prefs.pins.includes(id)) pinned++
    const counts = sessions.totals.get(id)
    working += counts?.working ?? 0
    waiting += counts?.waiting ?? 0
  }

  return (
    <section className={styles.page} aria-label="Linear" data-linear-projects>
      <header className={styles.head}>
        <div className={styles.line} data-linear-picker>
          {catalog?.projects.length ? (
            <>
              <VisuallyHidden role="heading" aria-level={1}>Linear</VisuallyHidden>
              <ProjectPicker key={catalog.scope.workspaceId + catalog.scope.userId} catalog={catalog} state={state} />
              <button type="button" className={styles.activeSwitch} role="switch" aria-checked={prefs.includeActive} onClick={state.toggleActive}>
                <span aria-hidden />Include active
              </button>
              <InputControlItem variant="checkbox" className={styles.all} label="All issues"
                state={prefs.all ? 'selected' : 'enabled'} onToggle={state.showAll} />
            </>
          ) : <Text as="h1" variant="heading-h3">Linear</Text>}
          <Button hierarchy="ghost" size="xs" iconOnly disabled={loading} onClick={state.refresh} aria-label={error ? 'Retry' : 'Refresh'}
            title={error ? 'Retry' : 'Refresh'} startIcon={<RefreshCw className={loading ? styles.spinning : undefined} />} />
        </div>
        {(projects.length > 0 || query) && (
          <div className={styles.tools}>
            <div className={styles.search}>
              <Search aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={e => state.search(e.target.value)} />
              {query && <Button hierarchy="ghost" size="xs" iconOnly startIcon={<X />} aria-label="Clear search" onClick={() => state.search('')} />}
            </div>
          </div>
        )}
        {state.settingsError && <Text role="alert" variant="body-sm" tone="system-warning">Could not load or save Linear preferences.</Text>}
        {catalog && state.links.error?.kind === 'transient' && (
          <Text role="alert" variant="body-sm" tone="system-warning">
            {state.links.error.message} <Button hierarchy="link" size="xs" onClick={() => void state.links.retry()}>Retry links</Button>
          </Text>
        )}
        {error && <Text role="alert" variant="body-sm" tone="system-warning">{error.message}</Text>}
      </header>
      <div ref={state.scroller} className={styles.scroller} role="region" aria-label="Project issues" aria-busy={loading}>
        <div ref={stack}>
          {catalog && matching.map(({ project, match }) => <ProjectSection key={linearTargetKey({ ...catalog.scope, projectId: project.id })}
            project={project} match={match} state={state} now={now} onView={onView} />)}
          {searchTerm && projects.length > 0 && !matching.length && (
            <Text className={styles.empty} role="status" variant="body-sm">
              {projects.some(project => !pages.get(project.id) || pages.get(project.id)?.loading) ? 'Searching projects…' : 'No matches.'}
            </Text>
          )}
          {!projects.length && (loading ? <Text className={styles.empty} role="status" variant="body-sm">Loading projects…</Text>
            : error ? null
            : catalog?.projects.length ? (
              <div className={styles.empty}>
                <Button size="sm" onClick={() => state.scroller.current?.closest('[data-linear-projects]')
                  ?.querySelector<HTMLButtonElement>('[data-linear-picker-trigger]')?.click()}>Pin a project</Button>
              </div>
            ) : <Text className={styles.empty} role="status" variant="body-sm">No projects in this workspace.</Text>)}
        </div>
      </div>
      {projects.length > 0 && (
        <footer className={styles.summary} role="region" aria-label="Linear project totals">
          <Text as="span" variant="body-xs" tone="secondary">{pinned} pinned · {projects.length - pinned} automatic</Text>
          <Text as="span" variant="body-xs">
            <Text as="span" variant="body-xs" tone={working ? 'accent-blue' : 'secondary'}>{working} working</Text>
            {' · '}
            <Text as="span" variant="body-xs" tone={waiting ? 'system-warning' : 'secondary'}>{waiting} needs you</Text>
          </Text>
        </footer>
      )}
    </section>
  )
}
