import { isRecord, isUuid } from '../../shared/guards'
import type { Catalog, Project } from '../../shared/linear'
import type { OrbitBridge } from '../../shared/types'

export type StackPrefs = { pins: string[]; includeActive: boolean; all: boolean }

type Settings = OrbitBridge['settings']

const queues = new WeakMap<Settings, Map<string, Promise<unknown>>>()

// A migration and a user's picks must finish in order, even across overlapping reads.
function serialize<T>(settings: Settings, key: string, operation: () => Promise<T>): Promise<T> {
  let queue = queues.get(settings)
  if (!queue) queues.set(settings, queue = new Map())
  const pending = queue.get(key)?.then(operation, operation) ?? Promise.resolve().then(operation)
  queue.set(key, pending)
  const release = () => {
    if (queue.get(key) === pending) queue.delete(key)
  }
  void pending.then(release, release)
  return pending
}

const baseKey = ({ workspaceId, userId }: Catalog['scope']) => 'linear.' + workspaceId + '.' + userId

function stored(raw: string | null): Record<string, unknown> {
  try {
    const value: unknown = raw && JSON.parse(raw)
    if (isRecord(value)) return value
  } catch {
    // Browsing can continue even when a local preference isn't valid JSON.
  }
  return {}
}

function pinsIn(projects: Project[], ids: readonly unknown[]): string[] {
  const allowed = new Set(projects.map(project => project.id))
  return [...new Set(ids.filter((id): id is string => isUuid(id) && allowed.has(id)))]
}

export function readStack(settings: Settings, catalog: Catalog): Promise<StackPrefs> {
  const base = baseKey(catalog.scope)
  const key = base + '.stack'
  return serialize(settings, key, async () => {
    const raw = await settings.get(key)
    if (raw !== null) {
      const { pins, includeActive, all } = stored(raw)
      return {
        pins: pinsIn(catalog.projects, Array.isArray(pins) ? pins : []),
        includeActive: includeActive !== false,
        all: all === true,
      }
    }
    const pins = pinsIn(catalog.projects, [await settings.get(base + '.project')])
    const all = pins.length > 0 && stored(await settings.get(base + '.' + pins[0] + '.view')).all === true
    const prefs = { pins, includeActive: true, all }
    await settings.set(key, JSON.stringify(prefs))
    return prefs
  })
}

export function writeStack(settings: Settings, catalog: Catalog, prefs: StackPrefs): Promise<void> {
  const key = baseKey(catalog.scope) + '.stack'
  const value = JSON.stringify({ ...prefs, pins: pinsIn(catalog.projects, prefs.pins) })
  return serialize(settings, key, () => settings.set(key, value))
}

export function visibleProjects(projects: Project[], prefs: StackPrefs, active: ReadonlySet<string>): Project[] {
  const byId = new Map(projects.map(project => [project.id, project]))
  const pins = pinsIn(projects, prefs.pins)
  const pinned = pins.map(id => byId.get(id)!)
  if (!prefs.includeActive) return pinned
  const pinnedIds = new Set(pins)
  const automatic = projects.filter(project => active.has(project.id) && !pinnedIds.has(project.id))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  return [...pinned, ...automatic]
}
