import type { IssueMatch, Project, Scope } from '../linear'
import type { PluginAccess } from './install'
import type { SessionRef } from '../thread'

export type HomeDestination = { cardKey: string } & (
  | { issue: IssueMatch; project?: never }
  | { project: Pick<Project, 'id' | 'name'>; issue?: never }
)

export type HomeReference = PluginAccess & { scope: Scope; id: string; key: string; url: string }
export type ProjectNotice = PluginAccess & (
  | { kind: 'open'; session: SessionRef; retained: string[] }
  | { kind: 'close' }
  | { kind: 'compose'; scope: Scope; project: Project; issue?: IssueMatch }
  | { kind: 'labels'; scope: Scope; workspaceSlug: string | null; labels: HomeDestination[]; partial?: string }
  | { kind: 'revoked' }
)
