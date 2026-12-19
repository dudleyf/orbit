import { Button, Text } from '@orbit/design-system'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { errorMessage } from '../../shared/errors'
import type { SubagentPage } from '../../shared/subagents'
import { mergeById, pageGap } from '../../shared/pages'
import type { OrbitBridge, Provider } from '../../shared/types'
import { useAction } from '../state/useAction'
import { usePollWhileShown } from '../state/usePollWhileShown'
import { Item, nearEnd } from './ThreadView'
import styles from './ThreadView.module.css'

interface Props {
  bridge: Pick<OrbitBridge, 'openLink'>
  provider: Provider
  title: string
  meta: string
  read(cursor: string | null): Promise<SubagentPage>
  everyMs: number
  readAgainOn: unknown
  live?: ReactNode
  note: ReactNode
}

export function ReadOnlyConversationView({ read, everyMs, readAgainOn, bridge, provider, title, meta, live, note }: Props) {
  /**
   * What has been read (null until the first read lands; `earlier` is the cursor of the page before the first shown),
   * for which reader, and how many pages read back have joined (so the view keeps the reader's place rather than
   * following the end). A new reader starts over: nothing read through the last one is shown.
   */
  const [state, setState] = useState<{ read: typeof read; pages: SubagentPage | null; joins: number; loadError: string | null }>({ read, pages: null, joins: 0, loadError: null })
  /** The newest read started last: an older one that lands after it, or one through a reader since replaced, is dropped. */
  const seq = useRef(0)
  if (state.read !== read) {
    seq.current++
    setState({ read, pages: null, joins: 0, loadError: null })
  }
  const older = useAction()
  const readNewest = useCallback(async () => {
    const mine = ++seq.current
    const mineOnly = (update: (s: typeof state) => typeof state) => setState((s) => (s.read === read ? update(s) : s))
    try {
      const page = await read(null)
      if (mine !== seq.current) return
      mineOnly((s) => {
        if (!s.pages || pageGap(s.pages, page)) return { ...s, loadError: null, pages: page }
        const messages = mergeById(s.pages.messages, page.messages)
        if (messages === s.pages.messages && !s.loadError) return s
        return { ...s, loadError: null, pages: { ...s.pages, messages } }
      })
    } catch (err) {
      if (mine !== seq.current) return
      mineOnly((s) => ({ ...s, loadError: errorMessage(err) }))
      throw err
    }
  }, [read])
  const readNow = usePollWhileShown(readNewest, everyMs)

  const earlier = state.pages?.earlier ?? null
  const showEarlier = useCallback(() => {
    if (!earlier) return
    void older.run(async () => {
      const page = await read(earlier)
      // What is shown was set aside for a newer page while this read (more came in than a page holds), or belongs to
      // another reader now: it does not join on.
      setState((s) =>
        s.read === read && s.pages?.earlier === earlier
          ? { ...s, joins: s.joins + 1, pages: { ...s.pages, messages: mergeById(page.messages, s.pages.messages), earlier: page.earlier } }
          : s,
      )
    })
  }, [earlier, older, read])

  const status = useRef(readAgainOn)
  const { pages, loadError, joins: earlierJoined } = state
  const items = pages?.messages
  useEffect(() => {
    const previous = status.current
    status.current = readAgainOn
    if (previous !== readAgainOn) void readNow()
  }, [readAgainOn, readNow])
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  /** How far the reader is from the end, kept as they scroll and as items land, for a page joining above. */
  const fromEnd = useRef(0)
  const joined = useRef(earlierJoined)
  const links = useAction()

  const place = useCallback(() => {
    const el = scrollRef.current
    if (el && atBottom.current) el.scrollTop = el.scrollHeight
  }, [])
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !items) return
    if (joined.current !== earlierJoined) el.scrollTop = el.scrollHeight - fromEnd.current
    else place()
    joined.current = earlierJoined
    fromEnd.current = el.scrollHeight - el.scrollTop
  }, [items, earlierJoined, place])
  useEffect(() => {
    const observer = new ResizeObserver(place)
    for (const el of [scrollRef.current, contentRef.current]) if (el) observer.observe(el)
    return () => observer.disconnect()
  }, [place])

  const { run: runLink } = links
  const openLink = useCallback((href: string) => void runLink(() => bridge.openLink(href, null)), [bridge, runLink])
  return (
    <div className={styles.view}>
      <div
        ref={scrollRef}
        className={`${styles.scroll} ${styles.unbarred}`}
        onScroll={(e) => {
          atBottom.current = nearEnd(e.currentTarget)
          fromEnd.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop
        }}
      >
        <div ref={contentRef} className={styles.measure}>
          <header className={styles.header}>
            <div className={styles.titleRow}>
              <Text variant="heading-h3" as="h1" className={styles.title}>
                {title}
              </Text>
            </div>
            <Text variant="body-sm" tone="tertiary" as="p" className={styles.meta}>
              {meta}
            </Text>
          </header>
          {loadError && (
            <Text variant="body-sm" tone="system-destructive" role="alert">
              {loadError}{' '}
              <Button hierarchy="link" size="xs" onClick={() => void readNow()}>
                Try again
              </Button>
            </Text>
          )}
          {earlier && (
            <Button hierarchy="secondary" size="xs" disabled={older.busy} onClick={showEarlier}>
              Show earlier messages
            </Button>
          )}
          {(older.error || links.error) && (
            <Text variant="body-sm" tone="system-destructive" role="alert">
              {older.error ?? links.error}
            </Text>
          )}
          {items && (
            <ol className={styles.items} aria-label="Thread">
              {items.map((item) => (
                <Item key={item.id} item={item} provider={provider} folder={null} onOpenLink={openLink} />
              ))}
              {live}
            </ol>
          )}
          {items?.length === 0 && !earlier && !loadError && (
            <Text variant="body-sm" tone="tertiary">
              No messages yet
            </Text>
          )}
          {note}
        </div>
      </div>
    </div>
  )
}
