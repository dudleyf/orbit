import { isRecord } from './guards'
import type { Catalog, Project, Scope } from './linear'

export const accountKey = ({ workspaceId, userId }: Scope) => 'linear.' + workspaceId + '.' + userId

export function stored(raw: string | null): Record<string, unknown> {
  try {
    const value: unknown = raw && JSON.parse(raw)
    if (isRecord(value)) return value
  } catch {
    // A malformed preference supplies no evidence for automatic links.
  }
  return {}
}

export function pinnedProjects(catalog: Catalog, pins: unknown): Project[] {
  if (!Array.isArray(pins)) return []
  const selected = new Set(pins)
  return catalog.projects.filter(project => selected.has(project.id))
}

/** Recheck the saved pins after the connector read. An automatic section alone cannot claim a title. */
export function savedPins(catalog: Catalog, get: (key: string) => string | null | undefined): Project[] {
  const { pins } = stored(get(accountKey(catalog.scope) + '.stack') ?? null)
  return pinnedProjects(catalog, pins)
}
