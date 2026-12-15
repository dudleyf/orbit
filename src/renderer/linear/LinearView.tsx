import { Button, InputControlItem, Search, Text, VisuallyHidden } from '@orbit/design-system'
import { ArrowUpRight, ChevronDown, ChevronRight, ChevronUp, Plus, RefreshCw, X } from 'lucide-react'
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { Detail } from '../../shared/linear'
import { projectTree, type Projection } from '../../shared/linearTree'
import { activityAt, familyOpens, rowTitle, sessionPlacement, type SessionFamily } from '../../shared/outside'
import { formatWhen } from '../../shared/status'
import type { OutsideRow } from '../../shared/types'
import { agoWords } from '../agents/words'
import { FoldedRows, FoldToggle, LinkButton, SessionCard, SessionRow, SideRows, sideCount, type CardLinks } from '../board/SessionCard'
import { COLUMN_LOOK } from '../board/look'
import { ticketLook } from '../board/TicketChip'
import { PROVIDER_LABEL } from '../composer/send'
import { OpenExternal } from '../openExternal'
import { Markdown } from '../thread/Markdown'
import { ProjectPicker } from './ProjectPicker'
import { visibleSessions, type Cards, type IssueSessions, type RelatedSession } from './sessions'
import type { LinearState } from './useLinearProject'
import styles from './LinearView.module.css'

const searchLabel = 'Search by title or ID'

type Monitor = {
  sessions: IssueSessions
  now: number
  onView(row: OutsideRow, family?: SessionFamily): void
}

export function LinearView({ state, ...monitor }: { state: LinearState } & Monitor): JSX.Element {
  const { catalog, selection, issues, view, loading, error, updatedAt } = state
  const { sessions, now } = monitor
  const projectHeading = useId()
  const projectContent = useId()
  const { rows, totals, revealed } = useMemo(() => projectTree(issues, sessions.activity, view), [issues, sessions.activity, view])
  useEffect(() => state.reveal(revealed), [state.reveal, revealed])
  // Once every earlier session resumes, a later history list starts folded again.
  useEffect(() => {
    if (loading || state.links.loading || !state.links.scope) return
    for (const id of view.expandedHistory) {
      const cards = id === selection?.projectId ? sessions.projectCards : sessions.byIssue.get(id)
      if (cards?.earlier.length || sessions.relatedByIssue.get(id)?.some(ref => ref.state === 'earlier')) continue
      state.showHistory(id, false)
    }
  }, [loading, state.links.loading, state.links.scope, view.expandedHistory, sessions, selection?.projectId, state.showHistory])
  useLayoutEffect(state.restoreScroll, [state.restoreScroll, sessions, view.all])
  const complete = updatedAt !== null
  return (
    <section className={styles.page} aria-label="Linear">
      <header className={styles.head}>
        <div className={styles.line}>
          {catalog?.projects.length ? (
            <>
              <VisuallyHidden role="heading" aria-level={1}>Linear</VisuallyHidden>
              <ProjectPicker key={catalog.scope.workspaceId + catalog.scope.userId} catalog={catalog}
                state={state} sessions={sessions} />
            </>
          ) : <Text as="h1" variant="heading-h3">Linear</Text>}
          <Button hierarchy="ghost" size="xs" disabled={loading} onClick={state.refresh}
            startIcon={<RefreshCw className={loading ? styles.spinning : undefined} />}>
            {error ? 'Retry' : 'Refresh'}
          </Button>
        </div>
        {complete && (
          <>
            <Text variant="body-sm">
              {totals.working + sessions.projectActivity.working} working · {totals.waiting + sessions.projectActivity.waiting} needs you · {totals.done} of {totals.total} {totals.total === 1 ? 'issue' : 'issues'} done
            </Text>
            <div className={styles.tools}>
              <div className={styles.search}>
                <Search aria-label={searchLabel} placeholder={searchLabel} value={view.query} onChange={e => state.search(e.target.value)} />
                {view.query && <Button hierarchy="ghost" size="xs" iconOnly startIcon={<X />} aria-label="Clear search" onClick={() => state.search('')} />}
              </div>
              <InputControlItem variant="checkbox" className={styles.all} label="Show all issues"
                state={view.all ? 'selected' : 'enabled'} onToggle={state.showAll} />
            </div>
          </>
        )}
        {state.settingsError && <Text role="alert" variant="body-sm" tone="system-warning">Could not load or save Linear preferences.</Text>}
        {catalog && state.links.error?.kind === 'transient' && (
          <Text role="alert" variant="body-sm" tone="system-warning">
            {state.links.error.message} <Button hierarchy="link" size="xs" onClick={() => void state.links.retry()}>Retry links</Button>
          </Text>
        )}
        {error && (
          <Text role="alert" variant="body-sm" tone="system-warning">
            <span>{error.message}</span>{updatedAt && <span> Last updated {agoWords(updatedAt, now)}.</span>}
          </Text>
        )}
      </header>
      <div ref={state.scroller} className={styles.scroller} role="region" aria-label="Project issues" aria-busy={loading}>
        {selection && (
          <section className={styles.projectSessions} aria-labelledby={projectHeading} data-project-sessions>
            <header className={styles.projectSessionsHead}>
              <Text as="h2" variant="body-emphasis-sm" id={projectHeading}>
                <Button hierarchy="ghost" size="xs" aria-expanded={view.projectSessionsOpen} aria-controls={projectContent}
                  onClick={state.foldProjectSessions} startIcon={view.projectSessionsOpen ? <ChevronDown /> : <ChevronRight />}>
                  Project sessions
                </Button>
              </Text>
              <Button ref={state.projectDraftButton} hierarchy="ghost" size="xs" startIcon={<Plus />} onClick={state.openProjectDraft}>
                New session
              </Button>
            </header>
            <div id={projectContent}>
              {view.projectSessionsOpen && <SessionCards destinationId={selection.projectId} bucket={sessions.projectCards}
                state={state} waitingFirst {...monitor} />}
            </div>
          </section>
        )}
        {rows.length ? (
          <ul className={styles.rows} data-issue-rows>
            {rows.map(row => <IssueRow key={row.issue.id} row={row} state={state} {...monitor} />)}
          </ul>
        ) : (
          <Text className={styles.empty} role="status" variant="body-sm">
            {complete ? (issues.length ? 'No matching issues.' : 'No issues in this project.')
              : loading ? (selection ? 'Loading issues…' : 'Loading projects…')
              : error ? null
              : catalog?.projects.length ? 'Choose a project to see its issues.'
              : 'No projects in this workspace.'}
          </Text>
        )}
      </div>
    </section>
  )
}

function IssueRow({ row, state, ...monitor }: { row: Projection['rows'][number]; state: LinearState } & Monitor) {
  const { issue, depth, expanded, hasChildren, missingParent, working, waiting } = row
  const open = useContext(OpenExternal)
  const { Icon, color } = ticketLook(issue)
  const at = { ...state.selection!, issueId: issue.id }
  const inspection = state.inspection?.issueId === issue.id ? state.inspection : null
  const compact = issue.statusType === 'completed' && !working && !waiting
  return (
    <li data-issue-id={issue.id} aria-current={state.view.jump?.id === issue.id ? 'location' : undefined}
      aria-level={depth + 1} className={styles.item} style={{ marginInlineStart: `min(${depth * 18}px, 20%)` }}>
      <div className={styles.row} data-compact={compact || undefined}>
        {hasChildren && (
          <button className={styles.fold} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${issue.key}`} aria-expanded={expanded}
            disabled={state.view.all || !!state.view.query.trim()} onClick={() => state.fold(issue.id, !expanded, row.onPath)}>
            {expanded ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
          </button>
        )}
        <Text as="button" className={styles.key} variant="body-xs" tone="secondary" aria-label={`Open ${issue.key} in Linear`}
          onClick={() => open(issue.url)}>{issue.key}</Text>
        <Text as="button" className={styles.title} variant={compact ? 'body-sm' : 'body-emphasis-sm'} aria-expanded={!!inspection}
          onClick={() => state.inspect(at)}>{issue.title}</Text>
        <Text as="span" variant="body-xs" tone="secondary" className={styles.status}>
          {hasChildren ? `${row.done} of ${row.total} done` : <><Icon size={13} color={color} aria-hidden />{issue.status}</>}
        </Text>
        <Button className={styles.start} hierarchy="ghost" size="xs" iconOnly startIcon={<Plus />}
          aria-label={`Start session for ${issue.key}`} onClick={() => state.openDraft(at)} />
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
      <SessionCards destinationId={issue.id} bucket={monitor.sessions.byIssue.get(issue.id)}
        related={monitor.sessions.relatedByIssue.get(issue.id)} state={state} {...monitor} />
    </li>
  )
}

function idleStatus(row: OutsideRow) {
  return row.lastTurn === 'failed' ? 'Failed' : row.lastTurn === 'interrupted' ? 'Interrupted' : 'Idle'
}

function SessionCards({ destinationId, state, bucket, related = [], waitingFirst, now, onView }: {
  destinationId: string
  state: LinearState
  bucket?: Cards
  related?: RelatedSession[]
  waitingFirst?: boolean
} & Pick<Monitor, 'now' | 'onView'>) {
  const visible = bucket ? visibleSessions(bucket, waitingFirst) : []
  const rows = bucket?.earlier ?? []
  if (!visible.length && !rows.length && !related.length) return null
  const earlier = related.filter(reference => reference.state === 'earlier')
  const historyOpen = state.view.expandedHistory.has(destinationId)
  return (
    <ul className={styles.cards}>
      {visible.map(family => {
        const { row, placement, ownPlacement, children, waitingOn } = family
        const at = new Date(family.at).toISOString()
        const open = (member: OutsideRow) => onView(member, family)
        if (placement.column !== 'recent') {
          return <SessionCard key={row.id} showActivity row={row} links={state.links} {...placement} done={ownPlacement.done}
            cardDone={placement.done} ownPlacement={ownPlacement} activeAt={at} sideSessions={children}
            waitingOn={waitingOn} now={now} onView={open} />
        }
        return (
          <SessionRow key={row.id} row={row} opens={familyOpens(family)} placement={placement} at={at} now={now}
            onView={open} busy={false} label={rowTitle(row)}
            actions={<LinkButton row={row} links={state.links} />}
            badge={<>
              <Text as="span" variant="body-xs" tone="secondary">{PROVIDER_LABEL[row.provider]}</Text>
              <Text as="span" variant="body-xs" tone={row.lastTurn === 'failed' ? 'system-destructive' : 'secondary'}>{idleStatus(row)}</Text>
            </>}
            below={children.length > 0 && (
              <FoldedRows count={sideCount(children.length)} label="Side sessions" rows={children}>
                <SideRows rows={children} now={now} busy={false} onView={open} />
              </FoldedRows>
            )} />
        )
      })}
      {related.map(reference => reference.state !== 'earlier' && (
        <Reference key={reference.family.row.id} reference={reference} onView={onView} links={state.links} />
      ))}
      {rows.length + earlier.length > 0 && (
        <EarlierSessions rows={rows} related={earlier} now={now} onView={onView} links={state.links}
          open={historyOpen} onToggle={() => state.showHistory(destinationId, !historyOpen)} />
      )}
    </ul>
  )
}

function Reference({ reference, onView, links }: { reference: RelatedSession; links: CardLinks } & Pick<Monitor, 'onView'>) {
  const { family, primaryKey, state } = reference
  const title = rowTitle(family.row)
  const status = state === 'earlier' ? 'Earlier' : state === 'idle' ? idleStatus(family.row) : COLUMN_LOOK[state].label
  return (
    <li className={styles.referenceRow}>
      <Text as="button" variant="body-sm" className={styles.reference} onClick={() => onView(familyOpens(family), family)}>
        <ArrowUpRight size={14} aria-hidden />
        <VisuallyHidden>Open related session</VisuallyHidden>
        <span className={styles.referenceTitle} title={title}>{title}</span>
        <Text as="span" variant="body-xs" tone="secondary" className={styles.primary}>· {primaryKey ?? 'Primary unavailable'}</Text>
        <Text as="span" variant="body-xs" tone="secondary" className={styles.referenceStatus}>{status}</Text>
      </Text>
      <LinkButton row={family.row} links={links} />
    </li>
  )
}

function EarlierSessions({ rows, related, now, onView, links, open, onToggle }: Pick<Monitor, 'now' | 'onView'> & {
  rows: OutsideRow[]
  related: RelatedSession[]
  links: CardLinks
  open: boolean
  onToggle(): void
}) {
  return (
    <li>
      <FoldToggle open={open} onToggle={onToggle} text={`Earlier sessions (${rows.length + related.length})`} />
      {open && (
        <ul className={styles.history}>
          {rows.map(row => (
            <SessionRow key={row.id} row={row} placement={sessionPlacement(row, now) ?? {
              column: 'previous', background: 0, unseen: false, done: false,
            }} at={activityAt(row)} now={now} busy={false} onView={onView}
              actions={<LinkButton row={row} links={links} />}
              badge={<Text as="span" variant="body-xs" tone="secondary">{PROVIDER_LABEL[row.provider]}</Text>} />
          ))}
          {related.map(reference => <Reference key={reference.family.row.id} reference={reference} onView={onView} links={links} />)}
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
