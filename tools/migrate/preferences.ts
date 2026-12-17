import { isRecord, isUuid } from '../../src/shared/guards'
import { stored } from '../../src/shared/linearStack'
import type { Records } from '../../src/main/plugins/records'

export function preferences(
  values: Map<string, string>,
  accessible: readonly string[],
  book: Records['book'],
  refFor: (card: string) => string,
) {
  const read = (name: string) => stored(values.get(name) ?? null)
  const legacy = values.get('project')
  const stack = read('stack')
  const inherited = !values.has('stack') && isUuid(legacy) && accessible.includes(legacy) ? legacy : undefined
  const pins = inherited ? [inherited] : Array.isArray(stack.pins) ? [...new Set(stack.pins.filter(isUuid))] : []
  const folds: Record<string, Record<string, boolean>> = {}
  for (const key of values.keys()) {
    const id = key.slice(0, -5)
    if (!key.endsWith('.view') || !isUuid(id)) continue
    const view = read(key)
    const state: Record<string, boolean> = { project: view.open !== false, direct: view.projectSessionsOpen !== false }
    if (isRecord(view.folds))
      for (const [issue, expanded] of Object.entries(view.folds)) {
        if (isUuid(issue) && typeof expanded === 'boolean') state[issue] = expanded
      }
    folds[id] = state
  }
  const preferences = {
    pins,
    includeActive: stack.includeActive !== false,
    folds,
    all: inherited ? read(inherited + '.view').all === true : stack.all === true,
    filters: { mine: values.get('mine') === 'true', working: values.get('working') === 'true' },
  }
  const { projectId, issueId, offset, top, cardKey } = read('stackScroll')
  if (
    !isUuid(projectId) ||
    typeof offset !== 'number' ||
    typeof top !== 'number' ||
    !Number.isFinite(offset) ||
    !Number.isFinite(top)
  )
    return { preferences }
  // The browser knows which targets are still visible and clamps top to its actual range.
  const ref = typeof cardKey === 'string' && cardKey ? refFor(cardKey) : undefined
  const related = ref && isUuid(issueId) && book.entries[ref]?.related.includes(issueId)
  return {
    preferences,
    anchor: {
      projectId,
      ...(isUuid(issueId) && { issueId }),
      ref,
      ...(related && { related: true }),
      offset,
      top: Math.max(0, top),
    },
  }
}
