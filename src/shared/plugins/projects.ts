import type { IssueMatch, Project, Scope } from '../linear'
import type { PluginAccess } from './install'
import type { SessionRef } from '../thread'
import type { TicketStateType } from '../tickets'

export const HOME_LABEL_LIFETIME_MS = 5 * 60_000
export type ReferenceTarget = { id: string; key: string; url: string; status?: string }
export type SessionLabel = {
  ref: string
  text: string
  reference?: Omit<ReferenceTarget, 'id'> & { collapseLeadingKey?: boolean }
}
export type VerifiedReference = ReferenceTarget & {
  token: string
  statusType?: TicketStateType | null
  collapseLeadingKey: boolean
}
export type HomeDestination = { cardKey: string; reference?: VerifiedReference; expiresAt?: number } & (
  | { issue: IssueMatch; project?: never; text?: never }
  | { project: Pick<Project, 'id' | 'name'>; issue?: never; text?: never }
  | { text: string; project?: never; issue?: never }
)

export type HomeReference = PluginAccess & { cardKey: string; token: string }
export type ProjectNotice = PluginAccess & (
  | { kind: 'open'; session: SessionRef; retained: string[] }
  | { kind: 'close' }
  | { kind: 'compose'; scope: Scope; project: Project; issue?: IssueMatch }
  | { kind: 'labels'; scope: Scope; workspaceSlug: string | null; labels: HomeDestination[]; partial?: string }
  | { kind: 'revoked' }
)
