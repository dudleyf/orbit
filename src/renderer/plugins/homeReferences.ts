import { pluginKey, type InstalledPlugin, type PluginAccess } from '../../shared/plugins/install'
import type { ProjectNotice } from '../../shared/plugins/projects'
import type { CardLinks } from '../board/SessionCard'
import type { OrbitBridge, OutsideRow } from '../../shared/types'

export type References = Extract<ProjectNotice,{kind:'labels'}>
export function mergeReferences(old: References | null, next: References): References {
  if (!next.partial || !old || old.source !== next.source || old.approvalRevision !== next.approvalRevision ||
    old.scope.userId !== next.scope.userId ||
    old.scope.workspaceId !== next.scope.workspaceId) return next
  return { ...next, labels: [...old.labels.filter(item => item.cardKey !== next.partial), ...next.labels] }
}

export function matchesPluginAccess(plugin: InstalledPlugin | undefined, access: Partial<PluginAccess> | null): boolean {
  return !!plugin?.approvalRevision && !!access &&
    plugin.approvalRevision === access.approvalRevision && pluginKey(plugin.source) === access.source
}

export function homeReferences(bridge: OrbitBridge, plugin: InstalledPlugin, references: References | null,
  current: () => boolean, clear: () => void, openLinks: (row: OutsideRow) => void): CardLinks {
  const refs = matchesPluginAccess(plugin, references) ? references : null
  const book: CardLinks['book'] = {entries:{},blocked:[]}
  const issues: CardLinks['issues'] = new Map()
  const projectNames = new Map<string, string>()
  if (refs) for (const { cardKey, issue, project } of refs.labels) {
    if (project) {
      book.entries[cardKey] = { primary:null,directProjectId:project.id,related:[],startedAt:0,source:'manual',revision:1 }
      projectNames.set(project.id, project.name)
      continue
    }
    book.entries[cardKey] = { primary:issue.id,related:[],startedAt:0,source:'manual',revision:1 }
    issues.set(issue.id,issue)
  }
  return {
    book, issues, openLinks, projectNames, workspaceSlug:refs?.workspaceSlug,
    openReference: async issue => {
      if (!refs || !issue.url || !current()) return
      try {
        const { source, approvalRevision, scope } = refs
        const { id, key, url } = issue
        await bridge.pluginSurface.openReference({ source, approvalRevision, scope, id, key, url })
      } catch { if (current()) clear() }
    },
  }
}
