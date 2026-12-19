import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import { isRecord, isUuid } from '../../shared/guards'

export type StackAnchor = { projectId: string; issueId?: string; cardKey?: string; offset: number; top: number }

const projectSelector = '[data-project-id]'
const issueSelector = '[data-issue-id]'
const cardSelector = '[data-linear-card]'

function cards(el: HTMLElement, selector = cardSelector) {
  return Array.from(el.querySelectorAll<HTMLElement>(selector), control => ({
    key: control.dataset.linearCard!,
    row: control.closest<HTMLElement>('li')!,
    issueId: control.closest<HTMLElement>(issueSelector)?.dataset.issueId,
  }))
}

function innerTop(el: HTMLElement) {
  return el.getBoundingClientRect().top + el.clientTop
}

function header(project: HTMLElement) {
  return project.querySelector<HTMLElement>('[data-project-heading]')?.getBoundingClientRect()
}

export function captureStack(el: HTMLElement): StackAnchor | null {
  const projects = Array.from(el.querySelectorAll<HTMLElement>(projectSelector))
  const top = el.scrollTop
  const viewport = el.getBoundingClientRect()
  const start = viewport.top + el.clientTop
  const project = projects.find(section => section.getBoundingClientRect().bottom > start) ?? projects[0]
  if (!project) return null
  const projectId = project.dataset.projectId!
  const projectTop = project.getBoundingClientRect().top
  if (!viewport.height || projectTop >= start) return { projectId, top, offset: start - projectTop }

  const line = Math.max(start, header(project)?.bottom ?? start)
  const intersects = ({ height, top, bottom }: DOMRect) => height > 0 && bottom > line && top < viewport.bottom
  const issue = Array.from(project.querySelectorAll<HTMLElement>(issueSelector)).find(row => intersects(row.getBoundingClientRect()))
  for (const control of project.querySelectorAll<HTMLElement>(cardSelector)) {
    const row = control.closest('li')
    if (!row) continue
    const rect = row.getBoundingClientRect()
    if (!intersects(rect)) continue
    if (!issue || rect.top <= Math.max(line, issue.getBoundingClientRect().top)) {
      return { projectId, issueId: control.closest<HTMLElement>(issueSelector)?.dataset.issueId,
        cardKey: control.dataset.linearCard, offset: line - rect.top, top }
    }
    break
  }
  if (issue) return { projectId, issueId: issue.dataset.issueId, offset: line - issue.getBoundingClientRect().top, top }
  return { projectId, top, offset: start - projectTop }
}

export function restoreStack(el: HTMLElement, anchor: StackAnchor): void {
  const { projectId, issueId, cardKey, top, offset } = anchor
  const project = el.querySelector<HTMLElement>(`[data-project-id="${CSS.escape(projectId)}"]`)
  const matchingCards = cardKey ? cards(el, `[data-linear-card="${CSS.escape(cardKey)}"]`) : []
  const card = matchingCards.find(card => card.issueId === issueId && card.row.closest(projectSelector) === project)
    ?? matchingCards.find(card => card.issueId === issueId)
    ?? (matchingCards.length === 1 ? matchingCards[0] : undefined)
  const issue = issueId && el.querySelector<HTMLElement>(`[data-issue-id="${CSS.escape(issueId)}"]`)
  const row = card?.row || issue
  const section = row ? row.closest<HTMLElement>(projectSelector) : project
  const start = innerTop(el)
  const headerHeight = row && section ? header(section)?.height ?? 0 : 0
  // The section's top is its header's position in the document before stickiness.
  const target = row || section
  const exact = card || (!cardKey && issue) || (!cardKey && !issueId)
  if (target && el.getBoundingClientRect().height) {
    const rect = target.getBoundingClientRect()
    const adjust = exact ? Math.min(offset, Math.max(0, rect.height - 1)) : 0
    el.scrollTop = Math.max(0, el.scrollTop + rect.top - start - headerHeight + adjust)
  } else {
    // The browser clamps the previous offset to the available scroll range.
    el.scrollTop = top
  }
}

function readAnchor(raw: string | null): StackAnchor | null {
  try {
    const value: unknown = raw && JSON.parse(raw)
    if (!isRecord(value)) return null
    const { projectId, issueId, cardKey, offset, top } = value
    if (!isUuid(projectId) || typeof offset !== 'number' || !Number.isFinite(offset)
      || typeof top !== 'number' || !Number.isFinite(top) || top < 0) return null
    return { projectId, issueId: isUuid(issueId) ? issueId : undefined,
      cardKey: typeof cardKey === 'string' && cardKey ? cardKey : undefined, offset, top }
  } catch {
    return null
  }
}

type Positions = {
  normal: StackAnchor | null
  search: StackAnchor | null
  jump?: StackAnchor
  restoredTop?: number
  timer?: ReturnType<typeof setTimeout>
  dirty: boolean
}

export function useStackScroll(key: string | null, visible: boolean, query: string,
  get: (key: string) => Promise<string | null>, save: (key: string, value: string) => void) {
  const scroller = useRef<HTMLDivElement>(null)
  const positions = useMemo<Positions>(() => ({ normal: null, search: null, dirty: false }), [key])
  const redraw = useReducer((n: number) => n + 1, 0)[1]
  const flush = useCallback(() => {
    clearTimeout(positions.timer)
    if (key && positions.dirty && positions.normal) save(key, JSON.stringify(positions.normal))
    positions.dirty = false
  }, [key, positions, save])
  const rememberNormal = useCallback((anchor: StackAnchor) => {
    positions.normal = anchor
    positions.dirty = true
    clearTimeout(positions.timer)
    positions.timer = setTimeout(flush, 200)
  }, [positions, flush])

  useEffect(() => {
    if (!key) return
    let current = true
    void get(key).then(raw => {
      if (!current || positions.normal) return
      positions.normal = readAnchor(raw)
      if (positions.normal) redraw()
    })
    return () => { current = false }
  }, [key, get, positions, redraw])

  const restoreScroll = useCallback(() => {
    const el = scroller.current
    if (!el || !visible) return
    const jump = !query && positions.jump
    if (jump && el.querySelector(`[data-issue-id="${CSS.escape(jump.issueId!)}"]`)) {
      restoreStack(el, jump)
      rememberNormal({ ...jump, top: el.scrollTop })
      positions.jump = undefined
    } else {
      const anchor = query ? positions.search : positions.normal
      if (anchor) restoreStack(el, anchor)
      else el.scrollTop = 0
    }
    positions.restoredTop = el.scrollTop
  }, [visible, positions, query, rememberNormal])

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !key || !visible) return
    const remember = () => {
      const restored = positions.restoredTop
      positions.restoredTop = undefined
      if (el.scrollTop === restored) return
      const anchor = captureStack(el)
      if (!anchor) return
      if (query) positions.search = anchor
      else rememberNormal(anchor)
    }
    el.addEventListener('scroll', remember)
    window.addEventListener('pagehide', flush)
    return () => {
      el.removeEventListener('scroll', remember)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [key, visible, query, positions, flush, rememberNormal])

  const jumpTo = useCallback((projectId: string, issueId: string) => {
    positions.jump = { projectId, issueId, offset: -8, top: 0 }
  }, [positions])

  return { scroller, restoreScroll, jumpTo, resetSearchScroll: () => { positions.search = null } }
}
