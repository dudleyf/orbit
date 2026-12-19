import { ChevronRight } from 'lucide-react'
import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { cx, useRefs } from './internal'
import styles from './Menu.module.css'
import { Text } from './Text'

/**
 * A menu's open state: `open`, `setOpen`, `show`, and `close` (which hands focus back to the trigger). While open, a
 * press outside `rootRef` closes it, and `onMenuKeyDown` closes it on Escape without the key reaching anything behind.
 * Put `rootRef` on the positioned wrapper holding the trigger and the menu, and `triggerRef` on the trigger.
 */
export function useDropdown<Trigger extends HTMLElement = HTMLButtonElement>() {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<Trigger>(null)

  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])

  const show = useCallback(() => setOpen(true), [])
  const close = useCallback(() => {
    setOpen(false)
    triggerRef.current?.focus()
  }, [])
  const onMenuKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close()
    },
    [close],
  )
  return { open, setOpen, show, close, rootRef, triggerRef, onMenuKeyDown }
}

/** Kept between a menu and the window's edge. */
const EDGE = 16
/** Between a menu and its trigger. */
const OFFSET = 4

/**
 * Keeps a menu in the window. On opening it takes a side: above its trigger when `placement` is `above`, else under it
 * if it fits there and otherwise whichever side has more room, at most as tall as that room (its list scrolls), and slides left if it would cross the right
 * edge. While open it keeps that side and that left edge, only refitting its height as its content or the controls
 * beside its trigger change size, so picking never makes it jump. Resizing the window places it afresh. All before
 * paint. The trigger's wrapper, the menu's parent, is what it measures from.
 */
function useStayInWindow(menuRef: RefObject<HTMLElement | null>, placement: DropdownPlacement) {
  useLayoutEffect(() => {
    const menu = menuRef.current
    const anchor = menu?.parentElement
    if (!menu || !anchor) return
    // A composer inside a scrollable pane can use only the space below its header.
    // Follow containing blocks, since an absolutely positioned menu can escape other ancestors.
    const clips: Element[] = []
    for (let box = menu.offsetParent; box; box = (box as HTMLElement).offsetParent) {
      if (getComputedStyle(box).overflowY !== 'visible') clips.push(box)
    }
    const { minWidth, maxWidth } = menu.style
    let kept: { above: boolean; left: number } | undefined

    const fit = () => {
      Object.assign(menu.style, { top: '', bottom: '', maxHeight: '', minWidth, maxWidth, translate: '' })
      const trigger = anchor.getBoundingClientRect()
      let top = 0
      let bottom = window.innerHeight
      let start = 0
      let end = window.innerWidth
      for (const clip of clips) {
        const rect = clip.getBoundingClientRect()
        top = Math.max(top, rect.top)
        bottom = Math.min(bottom, rect.bottom)
        start = Math.max(start, rect.left)
        end = Math.min(end, rect.right)
      }
      // Wrapping at a pane edge changes the height we must fit.
      const available = Math.max(0, end - start - 2 * EDGE)
      if (menu.getBoundingClientRect().width > available) {
        // A select's CSS minimum would otherwise override the cap.
        menu.style.minWidth = menu.style.maxWidth = `${available}px`
      }
      const height = menu.getBoundingClientRect().height
      const roomBelow = bottom - trigger.bottom - OFFSET - EDGE
      const roomAbove = trigger.top - top - OFFSET - EDGE
      const above = kept?.above ?? (placement === 'above' || (height > roomBelow && roomAbove > roomBelow))
      if (above) Object.assign(menu.style, { top: 'auto', bottom: `calc(100% + ${OFFSET}px)` })
      const room = above ? roomAbove : roomBelow
      if (height > room) menu.style.maxHeight = `${Math.max(0, room)}px`
      const box = menu.getBoundingClientRect()
      const left = Math.max(start + EDGE, Math.min(kept?.left ?? box.left, end - EDGE - box.width))
      if (left !== box.left) menu.style.translate = `${left - box.left}px 0`
      kept = { above, left }

      // Measuring the uncapped list can reset its scroll position even when the active row hasn't changed.
      const list = menu.querySelector<HTMLElement>('[aria-activedescendant]')
      const activeId = list?.getAttribute('aria-activedescendant')
      // A roving tab list puts focus directly on the active row.
      const active = list && activeId && list.scrollHeight > list.clientHeight
        ? document.getElementById(activeId)
        : menu.querySelector('[role="tab"]:focus')
      active?.scrollIntoView?.({ block: 'nearest', container: 'nearest' } as ScrollIntoViewOptions)
    }
    const replace = () => {
      kept = undefined
      fit()
    }
    // Only scrolling an ancestor can move the trigger. Streaming threads scroll independently.
    const scrolled = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) fit()
    }

    fit()
    const watcher = new ResizeObserver(fit)
    for (const clip of clips) watcher.observe(clip)
    for (const child of menu.children) watcher.observe(child)
    for (const neighbor of anchor.parentElement?.children ?? [anchor]) watcher.observe(neighbor)
    window.addEventListener('resize', replace)
    window.addEventListener('scroll', scrolled, true)
    return () => {
      watcher.disconnect()
      window.removeEventListener('resize', replace)
      window.removeEventListener('scroll', scrolled, true)
    }
  }, [menuRef, placement])
}

/** Where a menu opens: `auto` under its trigger unless there is more room above; `above` always over it. */
export type DropdownPlacement = 'auto' | 'above'

export interface DropdownMenuProps extends HTMLAttributes<HTMLDivElement> {
  placement?: DropdownPlacement
}
export type DropdownMenuSectionProps = HTMLAttributes<HTMLDivElement>

/**
 * The raised panel a dropdown opens: render it only while open, inside the trigger's positioned wrapper, which it
 * opens under (or above, near the window's bottom; always above with `placement="above"`). Fill it with a
 * `DropdownMenuList` of `MenuOption` rows and an optional `DropdownMenuFooter`, or anything else. The caller sets its
 * width.
 */
export const DropdownMenu = forwardRef<HTMLDivElement, DropdownMenuProps>(function DropdownMenu({ className, placement = 'auto', onContextMenu, ...props }, ref) {
  const own = useRef<HTMLDivElement>(null)
  useStayInWindow(own, placement)
  return (
    <div
      ref={useRefs(own, ref)}
      className={cx(styles.menu, className)}
      onContextMenu={(event) => {
        if (!(event.target instanceof HTMLElement && event.target.matches('input, textarea'))) event.preventDefault()
        onContextMenu?.(event)
      }}
      {...props}
    />
  )
})

/** The rows, edge to edge; it scrolls when the menu is capped. Give it a role (`listbox`, `menu`) and a name. */
export const DropdownMenuList = forwardRef<HTMLDivElement, DropdownMenuSectionProps>(function DropdownMenuList({ className, ...props }, ref) {
  return <div ref={ref} className={cx(styles.list, className)} {...props} />
})

/** An action or a status under the list, ruled off from it. */
export const DropdownMenuFooter = forwardRef<HTMLDivElement, DropdownMenuSectionProps>(function DropdownMenuFooter({ className, ...props }, ref) {
  return <div ref={ref} className={cx(styles.footer, className)} {...props} />
})

export interface MenuOptionProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  label: ReactNode
  /** Quiet text at the row's end. */
  count?: ReactNode
  /** A second, quieter line under the label. */
  description?: ReactNode
  /** The current choice: a steady tint. Sets `aria-selected`. */
  selected?: boolean
  /** The row under the pointer or the arrow keys. The list decides, so only one row is ever lit. */
  active?: boolean
  /** Depth in a tree; each level indents one chevron and gap. */
  level?: number
  /** Set for a row that opens: a chevron, pointing down while open. */
  expanded?: boolean
  /** The chevron was pressed. It opens or closes the row without choosing it. */
  onExpandedChange?: (expanded: boolean) => void
}

/**
 * One row of a menu. The list holds focus and points at the active row (`aria-activedescendant`), so rows take none.
 * An `option` unless `role` says otherwise.
 */
export const MenuOption = forwardRef<HTMLDivElement, MenuOptionProps>(function MenuOption(
  { label, count, description, selected = false, active = false, level = 0, expanded, onExpandedChange, role = 'option', className, style, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      role={role}
      aria-selected={selected}
      aria-expanded={expanded}
      className={cx(styles.option, className)}
      data-active={active || undefined}
      style={{ '--option-level': level, ...style } as CSSProperties}
      {...props}
    >
      {expanded !== undefined && (
        // For the pointer only: from the keyboard, the list's arrow keys open and close the row.
        <span
          className={styles.disclosure}
          data-open={expanded || undefined}
          aria-hidden
          onClick={(event) => {
            event.stopPropagation()
            onExpandedChange?.(!expanded)
          }}
        >
          <ChevronRight />
        </span>
      )}
      <span className={styles.label}>
        <Text variant="body-sm" tone="inherit">
          {label}
        </Text>
        {description != null && (
          <Text variant="body-xs" tone="tertiary">
            {description}
          </Text>
        )}
      </span>
      {count != null && (
        <Text variant="body-xs" tone="tertiary" className={styles.count}>
          {count}
        </Text>
      )}
    </div>
  )
})
