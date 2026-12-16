import { Button, Text, VisuallyHidden } from '@orbit/design-system'
import { ArrowUpRight, ChevronDown, ChevronRight, ChevronUp, FolderKanban, Pin, Plus } from 'lucide-react'
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { Detail, Issue, IssueMatch, Project, Selection } from '../../shared/linear'
import { projectTree, type Projection } from '../../shared/linearTree'
import { activityAt, familyMembers, familyOpens, rowTitle, sessionPlacement, type SessionFamily } from '../../shared/outside'
import { formatWhen } from '../../shared/status'
import type { OutsideRow } from '../../shared/types'
import { agoWords } from '../agents/words'
import { FoldedRows, FoldToggle, LinkButton, SessionCard, SessionRow, SideRows, sideCount, type CardLinks } from '../board/SessionCard'
import { COLUMN_LOOK } from '../board/look'
import { splitSessionTitle } from '../board/sessionTitle'
import { TicketChip, ticketForIssue } from '../board/TicketChip'
import { PROVIDER_LABEL } from '../composer/send'
import { OpenExternal } from '../openExternal'
import { Markdown } from '../thread/Markdown'
import type { LinearViewProps } from './LinearView'
import { emptySessions, visibleSessions, type Cards, type IssueSessions, type RelatedSession } from './sessions'
import { linearTargetKey, type LinearState } from './useLinearProject'
import styles from './LinearView.module.css'

const noIssues: Issue[] = []
const noSessions = emptySessions()

type Monitor = Omit<LinearViewProps, 'state'> & { sessions: IssueSessions }

type ProjectMatch = { sessions: IssueSessions; matchingIssues?: Set<string>; projectSessions: boolean; projectName: boolean }

function matchesTitle(row: OutsideRow, query: string) {
  const title = rowTitle(row)
  return title.toLowerCase().includes(query) || splitSessionTitle(title).text.toLowerCase().includes(query)
}

export function findProjectMatch(name: string, issues = noIssues, sessions = noSessions,
  linkedIssues: ReadonlyMap<string, IssueMatch>, query: string): ProjectMatch | null {
  const includes = (text: string) => text.toLowerCase().includes(query)
  if (!query) return { sessions, projectSessions: false, projectName: false }
  const projectName = includes(name)
  const matchesFamily = (family: SessionFamily) => familyMembers(family).some(({ row }) => matchesTitle(row, query))
  const onlyMatching = (cards: Cards): Cards => ({
    live: cards.live.filter(matchesFamily),
    idle: cards.idle.filter(matchesFamily),
    earlier: cards.earlier.filter(row => matchesTitle(row, query)),
  })
  const hasCards = (cards: Cards) => cards.live.length > 0 || cards.idle.length > 0 || cards.earlier.length > 0
  const matchesIssue = (issue?: Pick<Issue, 'key' | 'title'>) => issue && (includes(issue.key) || includes(issue.title))
  const matchingIssues = new Set<string>()
  const byIssue: IssueSessions['byIssue'] = new Map()
  const relatedByIssue: IssueSessions['relatedByIssue'] = new Map()
  const ids = new Set(issues.map(issue => issue.id))
  for (const issue of issues) {
    const cards = sessions.byIssue.get(issue.id)
    const references = sessions.relatedByIssue.get(issue.id) ?? []
    const matched = matchesIssue(issue)
    const selected = cards && (matched ? cards : onlyMatching(cards))
    const related = matched ? references : references.filter(({ family }) => matchesFamily(family))
    if (matched || (selected && hasCards(selected)) || related.length) matchingIssues.add(issue.id)
    if (selected) byIssue.set(issue.id, selected)
    if (related.length) relatedByIssue.set(issue.id, related)
  }
  // A verified active card can be shown while its destination tree loads.
  for (const [id, cards] of sessions.byIssue) {
    const issue = linkedIssues.get(id)
    if (ids.has(id) || !issue) continue
    const selected = matchesIssue(issue) ? cards : onlyMatching(cards)
    if (selected.live.length) {
      matchingIssues.add(id)
      byIssue.set(id, selected)
    }
  }
  const projectCards = onlyMatching(sessions.projectCards)
  const projectSessions = hasCards(projectCards)
  if (!projectName && !projectSessions && !matchingIssues.size) return null
  return { sessions: projectName ? sessions : { ...sessions, byIssue, relatedByIssue, projectCards },
    matchingIssues, projectSessions, projectName }
}

export function ProjectSection({ state, project, match, now, onView }: LinearViewProps & { project: Project; match: ProjectMatch }): JSX.Element {
  const id = project.id
  const selection = { ...state.catalog!.scope, projectId: id }
  const page = state.pages.get(id)
  const issues = page?.issues ?? noIssues
  const view = state.viewFor(id)
  const sessions = match.sessions
  const unfiltered = state.sessions.byProject.get(id) ?? noSessions
  const monitor = { now, onView, sessions }
  const heading = useId()
  const content = useId()
  const sessionsHeading = useId()
  const sessionsContent = useId()
  const { all, query, jump, folds, revealed: known } = view
  const { matchingIssues, projectName } = match
  const searching = !!query.trim()
  const open = searching || view.open || !!jump
  const projectSessionsOpen = match.projectSessions || view.projectSessionsOpen
  const { rows, totals, revealed } = useMemo(
    () => projectTree(issues, sessions.activity, { all, query, matchingIssues, includeUnmatched: projectName, jump, folds, revealed: known }),
    [issues, sessions.activity, all, query, matchingIssues, projectName, jump, folds, known],
  )
  const { reveal, showHistory } = state
  useEffect(() => reveal(id, revealed), [id, reveal, revealed])
  useEffect(() => {
    if (!page?.updatedAt || page.loading || state.links.loading || !state.links.scope) return
    for (const destination of view.expandedHistory) {
      const cards = destination === id ? unfiltered.projectCards : unfiltered.byIssue.get(destination)
      if (cards?.earlier.length || unfiltered.relatedByIssue.get(destination)?.some(ref => ref.state === 'earlier')) continue
      showHistory(id, destination, false)
    }
  }, [id, page, state.links.loading, state.links.scope, view.expandedHistory, unfiltered, showHistory])

  const pinned = state.prefs.pins.includes(id)
  const counts = state.sessions.totals.get(id)
  const issueIds = new Set(issues.map(issue => issue.id))
  const missing = [...sessions.byIssue].filter(([id, cards]) => !issueIds.has(id) && cards.live.length > 0)
  const loading = !page || page.loading
  return (
    <section className={styles.project} aria-labelledby={heading} data-project-id={id}>
      <header className={styles.projectHead} data-project-heading>
        <div className={styles.projectIcon}><FolderKanban aria-hidden size={16} /></div>
        <div className={styles.projectInfo}>
          <div className={styles.projectLabel}>
            <Text as="h2" variant="body-emphasis-md" id={heading} title={project.name}>{project.name}</Text>
            {!pinned && <Text as="span" variant="body-xs" className={styles.auto}>Auto</Text>}
            <Button hierarchy="ghost" size="xs" iconOnly startIcon={open ? <ChevronDown /> : <ChevronRight />}
              aria-label={`${open ? 'Collapse' : 'Expand'} ${project.name}`} aria-expanded={open} disabled={searching || !view.loaded}
              aria-controls={content} onClick={() => state.foldProject(id)} />
          </div>
          <div className={styles.projectCounts}>
            {counts?.working ? <Text as="span" variant="body-xs" tone="accent-blue">{counts.working} working</Text> : null}
            {counts?.waiting ? <Text as="span" variant="body-xs" tone="system-warning">{counts.waiting} needs you</Text> : null}
            {!counts && <Text as="span" variant="body-xs" tone="secondary">Quiet</Text>}
            {page?.updatedAt && <Text as="span" variant="body-xs" tone="secondary" title={`${totals.done} of ${totals.total} issues done`}>
              {totals.done}/{totals.total} done
            </Text>}
          </div>
        </div>
        <Button hierarchy="ghost" size="xs" iconOnly startIcon={<Pin fill={pinned ? 'currentColor' : 'none'} />}
          aria-label={`${pinned ? 'Unpin' : 'Pin'} ${project.name}`} title={`${pinned ? 'Unpin' : 'Pin'} ${project.name}`}
          data-pinned={pinned || undefined} aria-pressed={pinned} onClick={() => state.togglePin(id)} />
      </header>
      <div id={content} hidden={!open}>
        {open && (
          <>
            <section className={styles.projectSessions} aria-labelledby={sessionsHeading} data-project-sessions>
              <header className={styles.projectSessionsHead}>
                <Text as="h3" variant="body-emphasis-sm" id={sessionsHeading}>
                  <Button hierarchy="ghost" size="xs" aria-expanded={projectSessionsOpen} aria-controls={sessionsContent}
                    onClick={() => state.foldProjectSessions(id)} disabled={!view.loaded || match.projectSessions} startIcon={projectSessionsOpen ? <ChevronDown /> : <ChevronRight />}>
                    Project sessions
                  </Button>
                </Text>
                <Button data-linear-launcher={linearTargetKey(selection)} hierarchy="ghost" size="xs" startIcon={<Plus />}
                  onClick={() => state.openProjectDraft(selection)}>
                  New session
                </Button>
              </header>
              <div id={sessionsContent}>
                {projectSessionsOpen && <SessionCards projectId={id} destinationId={id} bucket={sessions.projectCards}
                  state={state} waitingFirst {...monitor} />}
              </div>
            </section>
            {page?.error && (
              <Text className={styles.pageError} role="alert" variant="body-sm" tone="system-warning">
                {page.error}{page.updatedAt && ` Last updated ${agoWords(page.updatedAt, now)}.`}{' '}
                <Button hierarchy="link" size="xs" onClick={() => state.retry(id)}>Retry {project.name}</Button>
              </Text>
            )}
            {missing.map(([issueId, cards]) => {
              const issue = state.links.issues.get(issueId)
              if (!issue) return null
              return (
                <section key={issueId} className={styles.unavailableIssue} aria-label={issue.key} data-issue-id={issueId}>
                  <header className={styles.fallbackIssueHead}>
                    <Text as="h3" variant="body-emphasis-sm">{issue.title}</Text>
                    <span className={styles.ticket}>
                      <TicketChip tickets={[ticketForIssue(issue)]} variant="reference" openLabel={`Open ${issue.key} in Linear`} />
                    </span>
                  </header>
                  <SessionCards projectId={id} destinationId={issueId} underIssueKey={issue.key}
                    bucket={{ live: cards.live, idle: [], earlier: [] }} state={state} {...monitor} />
                </section>
              )
            })}
            {rows.length > 0 ? (
              <ul className={styles.rows} data-issue-rows>
                {rows.map(row => <IssueRow key={row.issue.id} row={row} selection={selection} state={state} {...monitor} />)}
              </ul>
            ) : !page?.error && !searching && (
              <Text className={styles.empty} role="status" variant="body-sm">
                {loading ? 'Loading issues…' : issues.length ? 'No matching issues.' : 'No issues in this project.'}
              </Text>
            )}
          </>
        )}
      </div>
    </section>
  )
}

function IssueRow({ row, selection, state, ...monitor }: { row: Projection['rows'][number]; selection: Selection; state: LinearState } & Monitor) {
  const { issue, depth, expanded, hasChildren, missingParent, working, waiting } = row
  const at = { ...selection, issueId: issue.id }
  const targetKey = linearTargetKey(at)
  const inspection = state.inspection && linearTargetKey(state.inspection.target) === targetKey ? state.inspection : null
  const compact = issue.statusType === 'completed' && !working && !waiting
  return (
    <li data-issue-id={issue.id} aria-current={state.viewFor(selection.projectId).jump?.id === issue.id ? 'location' : undefined}
      aria-level={depth + 1} className={styles.item} style={{ marginInlineStart: `min(${depth * 18}px, 20%)` }}>
      <div className={styles.row} data-compact={compact || undefined}>
        {hasChildren && (
          <button className={styles.fold} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${issue.key}`} aria-expanded={expanded}
            disabled={!state.viewFor(selection.projectId).loaded || state.prefs.all || !!state.query.trim()} onClick={() => state.fold(selection.projectId, issue.id, !expanded, row.onPath)}>
            {expanded ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
          </button>
        )}
        <Text as="button" className={styles.title} variant={compact ? 'body-sm' : 'body-emphasis-sm'} aria-expanded={!!inspection}
          onClick={() => state.inspect(at)}>{issue.title}</Text>
        {hasChildren && <Text as="span" variant="body-xs" tone="secondary" className={styles.progress}>
          {`${row.done}/${row.total}`}
        </Text>}
        <span className={styles.ticket}>
          <TicketChip tickets={[ticketForIssue(issue)]} variant="reference" openLabel={`Open ${issue.key} in Linear`} />
        </span>
        <Button className={styles.start} hierarchy="ghost" size="xs" iconOnly startIcon={<Plus />}
          aria-label={`Start session for ${issue.key}`} data-linear-launcher={targetKey} onClick={() => state.openDraft(at)} />
        {missingParent && <Text variant="body-xs" tone="tertiary" className={styles.note}>Parent {issue.parent}</Text>}
        {hasChildren && !expanded && (working > 0 || waiting > 0) && (
          <Text variant="body-xs" tone="secondary" className={styles.note}>{working} working · {waiting} needs you</Text>
        )}
      </div>
      {inspection && (
        <section className={styles.details} aria-label={`Details for ${issue.key}`}>
          {!inspection.result ? <Text variant="body-sm" role="status">Loading issue…</Text>
            : inspection.result.kind === 'ok' ? <IssueDetail detail={inspection.result.value.detail} />
            : <Text variant="body-sm" tone="system-warning" role="alert">
                {inspection.result.message} <Button hierarchy="link" size="xs" onClick={() => state.inspect(at)}>Retry details</Button>
              </Text>}
        </section>
      )}
      <SessionCards projectId={selection.projectId} destinationId={issue.id} underIssueKey={issue.key} bucket={monitor.sessions.byIssue.get(issue.id)}
        related={monitor.sessions.relatedByIssue.get(issue.id)} state={state} {...monitor} />
    </li>
  )
}

function idleStatus(row: OutsideRow) {
  return row.lastTurn === 'failed' ? 'Failed' : row.lastTurn === 'interrupted' ? 'Interrupted' : 'Idle'
}

function SessionCards({ projectId, destinationId, underIssueKey, state, bucket, related = [], waitingFirst, now, onView }: {
  projectId: string
  destinationId: string
  underIssueKey?: string
  state: LinearState
  bucket?: Cards
  related?: RelatedSession[]
  waitingFirst?: boolean
} & Pick<Monitor, 'now' | 'onView'>) {
  const visible = bucket ? visibleSessions(bucket, waitingFirst) : []
  const rows = bucket?.earlier ?? []
  if (!visible.length && !rows.length && !related.length) return null
  const earlier = related.filter(reference => reference.state === 'earlier')
  const historyOpen = state.viewFor(projectId).expandedHistory.has(destinationId)
  const query = state.query.trim().toLowerCase()
  return (
    <ul className={styles.cards}>
      {visible.map(family => {
        const { row, placement, ownPlacement, children, waitingOn } = family
        const at = new Date(family.at).toISOString()
        const open = (member: OutsideRow) => onView(member, family)
        if (placement.column !== 'recent') {
          return <SessionCard key={row.id} showActivity row={row} links={state.links} underIssueKey={underIssueKey} {...placement} done={ownPlacement.done}
            cardDone={placement.done} ownPlacement={ownPlacement} activeAt={at} sideSessions={children}
            waitingOn={waitingOn} now={now} onView={open} />
        }
        return (
          <SessionRow key={row.id} row={row} links={state.links} underIssueKey={underIssueKey} opens={familyOpens(family)} placement={placement} at={at} now={now}
            onView={open} busy={false} label={rowTitle(row)}
            actions={<LinkButton row={row} links={state.links} />}
            badge={<>
              <Text as="span" variant="body-xs" tone="secondary">{PROVIDER_LABEL[row.provider]}</Text>
              <Text as="span" variant="body-xs" tone={row.lastTurn === 'failed' ? 'system-destructive' : 'secondary'}>{idleStatus(row)}</Text>
            </>}
            below={children.length > 0 && (
              <FoldedRows count={sideCount(children.length)} label="Side sessions" rows={children}>
                <SideRows rows={children} underIssueKey={underIssueKey} now={now} busy={false} onView={open} />
              </FoldedRows>
            )} />
        )
      })}
      {related.map(reference => reference.state !== 'earlier' && (
        <Reference key={reference.family.row.id} reference={reference} onView={onView} links={state.links}
          query={query} now={now} underIssueKey={underIssueKey} />
      ))}
      {rows.length + earlier.length > 0 && (
        <EarlierSessions rows={rows} related={earlier} underIssueKey={underIssueKey} query={query} now={now} onView={onView} links={state.links}
          open={historyOpen} disabled={!state.viewFor(projectId).loaded}
          onToggle={() => state.showHistory(projectId, destinationId, !historyOpen)} />
      )}
    </ul>
  )
}

function Reference({ reference, onView, links, query, now, underIssueKey }: {
  reference: RelatedSession
  links: CardLinks
  query: string
  underIssueKey?: string
} & Pick<Monitor, 'now' | 'onView'>) {
  const { family, primaryKey, state } = reference
  const title = rowTitle(family.row)
  const status = state === 'earlier' ? 'Earlier' : state === 'idle' ? idleStatus(family.row) : COLUMN_LOOK[state].label
  const open = (row: OutsideRow) => onView(row, family)
  const showChildren = query && family.children.some(({ row }) => matchesTitle(row, query))
  return (
    <li>
      <div className={styles.referenceRow}>
        <Text as="button" variant="body-sm" className={styles.reference} onClick={() => open(familyOpens(family))}>
          <ArrowUpRight size={14} aria-hidden />
          <VisuallyHidden>Open related session</VisuallyHidden>
          <span className={styles.referenceTitle} title={title}>{title}</span>
          <Text as="span" variant="body-xs" tone="secondary" className={styles.primary}>· {primaryKey ?? 'Primary unavailable'}</Text>
          <Text as="span" variant="body-xs" tone="secondary" className={styles.referenceStatus}>{status}</Text>
        </Text>
        <LinkButton row={family.row} links={links} />
      </div>
      {showChildren && (
        <FoldedRows count={sideCount(family.children.length)} label="Side sessions" rows={family.children}>
          <SideRows rows={family.children} underIssueKey={underIssueKey} now={now} busy={false} onView={open} />
        </FoldedRows>
      )}
    </li>
  )
}

function EarlierSessions({ rows, related, underIssueKey, query, now, onView, links, open, disabled, onToggle }: Pick<Monitor, 'now' | 'onView'> & {
  rows: OutsideRow[]
  related: RelatedSession[]
  underIssueKey?: string
  query: string
  links: CardLinks
  open: boolean
  disabled: boolean
  onToggle(): void
}) {
  return (
    <li>
      <FoldToggle open={open} disabled={disabled} onToggle={onToggle} text={`Earlier sessions (${rows.length + related.length})`} />
      {open && (
        <ul className={styles.history}>
          {rows.map(row => (
            <SessionRow key={row.id} row={row} links={links} underIssueKey={underIssueKey} placement={sessionPlacement(row, now) ?? {
              column: 'previous', background: 0, unseen: false, done: false,
            }} at={activityAt(row)} now={now} busy={false} onView={onView}
              actions={<LinkButton row={row} links={links} />}
              badge={<Text as="span" variant="body-xs" tone="secondary">{PROVIDER_LABEL[row.provider]}</Text>} />
          ))}
          {related.map(reference => <Reference key={reference.family.row.id} reference={reference} onView={onView} links={links}
            query={query} now={now} underIssueKey={underIssueKey} />)}
        </ul>
      )}
    </li>
  )
}

function IssueDetail({ detail }: { detail: Detail }) {
  const viewport = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const el = viewport.current!
    if (expanded) return
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight)
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    observer.observe(el.firstElementChild!)
    measure()
    return () => observer.disconnect()
  }, [expanded])
  return (
    <>
      <div ref={viewport} className={expanded ? undefined : styles.preview} tabIndex={!expanded && overflows ? 0 : undefined}>
        <div className={styles.content}>
          <Markdown webOnly text={detail.description || 'No description.'} />
          <IssueDiscussion detail={detail} />
        </div>
      </div>
      {overflows && (
        <Button hierarchy="link" size="xs" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          startIcon={expanded ? <ChevronUp /> : <ChevronDown />}>
          {expanded ? 'Show less' : 'Show full issue'}
        </Button>
      )}
    </>
  )
}

function IssueDiscussion({ detail }: { detail: Detail }) {
  const open = useContext(OpenExternal)
  return (
    <>
      {detail.missing.length > 0 && <Text variant="body-xs" tone="system-warning">Unavailable from Linear · {detail.missing.join(', ')}</Text>}
      {detail.blockers.length > 0 && <Text variant="body-sm">Blocked by {detail.blockers.join(', ')}</Text>}
      {detail.links.map(url => (
        <Text as="button" key={url} variant="body-sm" tone="accent-blue" className={styles.link} onClick={() => open(url)}>{url}</Text>
      ))}
      {detail.comments.length > 0 && <Text as="h2" variant="body-emphasis-sm" className={styles.comments}>Recent comments</Text>}
      {detail.comments.map(({ author, createdAt, body }, index) => (
        <div key={index}>
          <Text variant="body-xs" tone="tertiary">{author} · <time dateTime={createdAt}>{formatWhen(createdAt, Date.now())}</time></Text>
          <Markdown webOnly text={body} />
        </div>
      ))}
      {detail.moreComments && (
        <Text as="button" variant="body-sm" tone="accent-blue" className={styles.link} onClick={() => open(detail.issue.url)}>
          Earlier comments in Linear
        </Text>
      )}
    </>
  )
}
