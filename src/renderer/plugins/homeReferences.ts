import { useCallback, useEffect, useRef, useState } from 'react'
import { pluginKey, type InstalledPlugin, type PluginAccess } from '../../shared/plugins/install'
import { HOME_LABEL_LIFETIME_MS, type HomeDestination, type ProjectNotice } from '../../shared/plugins/projects'
import type { CardLinks } from '../board/SessionCard'
import type { OrbitBridge, OutsideRow } from '../../shared/types'

export type References = Extract<ProjectNotice, { kind: 'labels' }>

export function mergeReferences(old: References | undefined, next: References): References {
  const expiresAt = Date.now() + HOME_LABEL_LIFETIME_MS
  const labels: HomeDestination[] = next.labels.map(label => ({ expiresAt, ...label }))
  if (next.partial && old && old.source === next.source && old.approvalRevision === next.approvalRevision &&
      old.scope.userId === next.scope.userId && old.scope.workspaceId === next.scope.workspaceId) {
    labels.push(...old.labels.filter(item => item.cardKey !== next.partial))
  }
  return { ...next, labels }
}

/** One active account per installation. A shortcut replaces only the selected family's labels. */
export function useHomeReferences() {
  const [references, setReferences] = useState<References[]>([])
  const live = useRef(references)
  live.current = references
  const clearReferences = useCallback((source: string) => {
    live.current = live.current.filter(item => item.source !== source)
    setReferences(old => old.filter(item => item.source !== source))
  }, [])
  const receiveReferences = useCallback((notice: References) => {
    setReferences(old => {
      const merged = mergeReferences(old.find(item => item.source === notice.source), notice)
      const others = old.filter(item => item.source !== notice.source)
      return merged.labels.length ? [...others, merged] : others
    })
  }, [])
  useEffect(() => {
    if (!references.length) return
    let next = Date.now() + HOME_LABEL_LIFETIME_MS
    for (const item of references) for (const label of item.labels) next = Math.min(next, label.expiresAt ?? next)
    const expiry = setTimeout(() => setReferences(old => old.flatMap(item => {
      const labels = item.labels.filter(label => label.expiresAt && label.expiresAt > Date.now())
      return labels.length ? [{ ...item, labels }] : []
    })), Math.max(0, next - Date.now()))
    return () => clearTimeout(expiry)
  }, [references])
  return { references, receiveReferences, clearReferences, current: (item: References) => live.current.includes(item) }
}

export function matchesPluginAccess(plugin: InstalledPlugin | undefined, access: Partial<PluginAccess> | null): boolean {
  return !!plugin?.enabled && !!plugin.approvalRevision && !!access &&
    plugin.approvalRevision === access.approvalRevision && pluginKey(plugin.source) === access.source
}

export function homeReferences(bridge: OrbitBridge, plugins: InstalledPlugin[], publications: References[],
  current: (refs: References) => boolean, clear: (source: string) => void, openLinks: (row: OutsideRow) => void): CardLinks {
  const book: CardLinks['book'] = { entries: {}, blocked: [] }
  const issues: CardLinks['issues'] = new Map()
  const projectNames = new Map<string, string>()
  const pluginLabels = new Map<string, HomeDestination[]>()
  const owners = new Map<string, References>()
  const seen = new Set<string>()
  const now = Date.now()
  for (const refs of publications) {
    if (!plugins.some(item => matchesPluginAccess(item, refs))) continue
    for (const label of refs.labels) {
      const { cardKey, issue, project, reference } = label
      if (label.expiresAt !== undefined && label.expiresAt <= now) continue
      if (project || issue) {
        book.entries[cardKey] = { primary: issue?.id ?? null, directProjectId: project?.id, related: [], startedAt: 0, source: 'manual', revision: 1 }
        if (issue) issues.set(issue.id, issue)
        if (project) {
          projectNames.set(project.id, project.name)
          continue
        }
      }
      if (reference) {
        const destination = JSON.stringify([cardKey, refs.scope.workspaceId, refs.scope.userId, reference.url])
        if (seen.has(destination)) continue
        seen.add(destination)
        owners.set(reference.token, refs)
      }
      const labels = pluginLabels.get(cardKey) ?? []
      labels.push(label)
      pluginLabels.set(cardKey, labels)
    }
  }
  return {
    book, issues, openLinks, projectNames, pluginLabels,
    openReference: async (cardKey, token) => {
      const refs = owners.get(token)
      if (!refs || !current(refs)) return
      const { source, approvalRevision } = refs
      try {
        await bridge.pluginSurface.openReference({ source, approvalRevision, cardKey, token })
      } catch { if (current(refs)) clear(source) }
    },
  }
}
