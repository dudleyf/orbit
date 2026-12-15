import { Button, InputControlItem, Search, Text, VisuallyHidden } from '@orbit/design-system'
import { ChevronDown, ChevronRight, ChevronUp, Plus, RefreshCw, X } from 'lucide-react'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { Detail } from '../../shared/linear'
import { activityAt, familyOpens, rowTitle, sessionPlacement } from '../../shared/outside'
import { formatWhen } from '../../shared/status'
import type { OutsideRow } from '../../shared/types'
import { agoWords } from '../agents/words'
import { FoldedRows, FoldToggle, SessionCard, SessionRow, SideRows, sideCount } from '../board/SessionCard'
import { ticketLook } from '../board/TicketChip'
import { PROVIDER_LABEL } from '../composer/send'
import { OpenExternal } from '../openExternal'
import { Markdown } from '../thread/Markdown'
import { ProjectPicker } from './ProjectPicker'
import { visibleSessions, type IssueSessions } from './sessions'
import { projectTree, type Projection } from './tree'
import type { LinearState } from './useLinearProject'
import styles from './LinearView.module.css'

const searchLabel = 'Search by title or ID'

type Monitor = {
  sessions: IssueSessions
  now: number
  onView(row: OutsideRow): void
}

export function LinearView({ state, ...monitor }: { state: LinearState } & Monitor): JSX.Element {
  const { catalog, selection, issues, view, loading, error, updatedAt } = state
  const { sessions, now } = monitor
  const { rows, totals, revealed } = useMemo(() => projectTree(issues, sessions.activity, view), [issues, sessions.activity, view])
  useEffect(() => state.reveal(revealed), [state.reveal, revealed])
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
                state={state} workingIssues={sessions.workingIssues} />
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
              {totals.working} working · {totals.waiting} needs you · {totals.done} of {totals.total} {totals.total === 1 ? 'issue' : 'issues'} done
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
        {error && (
          <Text role="alert" variant="body-sm" tone="system-warning">
            <span>{error.message}</span>{updatedAt && <span> Last updated {agoWords(updatedAt, now)}.</span>}
          </Text>
        )}
      </header>
      <div ref={state.scroller} className={styles.scroller} role="region" aria-label="Project issues" aria-busy={loading}>
        {rows.length ? (
          <ul className={styles.rows}>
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
      <IssueCards issueId={issue.id} {...monitor} />
    </li>
  )
}

function IssueCards({ issueId, sessions, now, onView }: { issueId: string } & Monitor) {
  const bucket = sessions.byIssue.get(issueId)
  if (!bucket) return null
  return (
    <ul className={styles.cards}>
      {visibleSessions(bucket).map(family => {
        const { row, placement, ownPlacement, children, waitingOn } = family
        const at = new Date(family.at).toISOString()
        if (placement.column !== 'recent') {
          return <SessionCard key={row.id} showActivity row={row} {...placement} done={ownPlacement.done}
            cardDone={placement.done} ownPlacement={ownPlacement} activeAt={at} sideSessions={children}
            waitingOn={waitingOn} now={now} onView={onView} />
        }
        const status = row.lastTurn === 'failed' ? 'Failed' : row.lastTurn === 'interrupted' ? 'Interrupted' : 'Idle'
        return (
          <SessionRow key={row.id} row={row} opens={familyOpens(family)} placement={placement} at={at} now={now}
            onView={onView} busy={false} label={rowTitle(row)}
            badge={<>
              <Text as="span" variant="body-xs" tone="secondary">{PROVIDER_LABEL[row.provider]}</Text>
              <Text as="span" variant="body-xs" tone={row.lastTurn === 'failed' ? 'system-destructive' : 'secondary'}>{status}</Text>
            </>}
            below={children.length > 0 && (
              <FoldedRows count={sideCount(children.length)} label="Side sessions" rows={children}>
                <SideRows rows={children} now={now} busy={false} onView={onView} />
              </FoldedRows>
            )} />
        )
      })}
      {bucket.earlier.length > 0 && <EarlierSessions rows={bucket.earlier} now={now} onView={onView} />}
    </ul>
  )
}

function EarlierSessions({ rows, now, onView }: { rows: OutsideRow[] } & Pick<Monitor, 'now' | 'onView'>) {
  const [open, setOpen] = useState(false)
  return (
    <li>
      <FoldToggle open={open} onToggle={() => setOpen(!open)} text={`Earlier sessions (${rows.length})`} />
      {open && (
        <ul className={styles.history}>
          {rows.map(row => (
            <SessionRow key={row.id} row={row} placement={sessionPlacement(row, now) ?? {
              column: 'previous', background: 0, unseen: false, done: false,
            }} at={activityAt(row)} now={now} busy={false} onView={onView}
              badge={<Text as="span" variant="body-xs" tone="secondary">{PROVIDER_LABEL[row.provider]}</Text>} />
          ))}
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
