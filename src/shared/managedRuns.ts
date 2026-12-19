import { isDays, isTime } from './schedule'
import type { AgentPlan, Revision } from './portableAgents'
import type { CliProvider } from './types'

export const MANAGED_CADENCES = ['daily', 'weekdays', 'custom'] as const
export type ManagedCadence = (typeof MANAGED_CADENCES)[number]
export const isManagedCadence = (value: unknown): value is ManagedCadence =>
  MANAGED_CADENCES.some((cadence) => cadence === value)

export interface ManagedTiming {
  /** Optional wall-clock time in this Mac's timezone. */
  time: string | null
  cadence?: ManagedCadence
  /** Custom weekdays, 0 = Sunday through 6 = Saturday. */
  days?: number[]
}

export function managedTiming({ time, cadence = 'daily', days }: Record<string, unknown>): ManagedTiming {
  if (time !== null && !isTime(time)) throw new Error('Enter a valid local schedule time or leave it blank.')
  if (!isManagedCadence(cadence)) throw new Error('Choose a schedule repeat option.')
  if (cadence === 'custom') {
    if (!Array.isArray(days) || !isDays([...days]) || !days.length || new Set(days).size !== days.length)
      throw new Error('Choose one or more distinct days of the week.')
    return { time, cadence, days: [...days].sort((a, b) => a - b) }
  }
  if (days !== undefined) throw new Error('Choose Specific days to set individual days.')
  return { time, cadence }
}

export interface ManagedConfig extends ManagedTiming {
  folder: string
  provider: CliProvider
  model: string
  /** Null or absent leaves effort to the provider. */
  effort?: string | null
}

export interface ManagedModel {
  provider: CliProvider
  id: string
  label: string
  efforts: readonly string[]
}

export function managedEffort(value: unknown): ManagedConfig['effort'] {
  if (value === undefined || value === null || (typeof value === 'string' && value)) return value
  throw new Error('Choose a valid reasoning effort or use the provider default.')
}

export function managedModelError(model: ManagedModel | undefined, effort: ManagedConfig['effort']): string | null {
  if (!model) return 'The selected provider or model is unavailable. Review run settings.'
  if (effort != null && !model.efforts.includes(effort))
    return 'The selected reasoning effort is unavailable for this model. Review run settings.'
  return null
}

export type ManagedOutcome = 'starting' | 'handed_off' | 'completed' | 'failed' | 'interrupted'
export interface ManagedAttempt {
  id: string
  at: number
  trigger: 'manual' | 'scheduled'
  outcome: ManagedOutcome
  runId: string | null
  sessionLink: string | null
}

export interface ManagedProject {
  folder: string
  folderId: string
}

export interface ManagedBinding extends ManagedConfig {
  token: string
  revision: number
  approved: boolean
  enabled: boolean
}

export interface ManagedState {
  binding: ManagedBinding | null
  models: ManagedModel[]
  nextAt: number | null
  timeZone: string
  runId: string | null
  busy: boolean
  canRun: boolean
  status: string | null
  lastAt: number | null
  lastAttempt: 'preparing' | 'sent' | 'failed' | 'interrupted' | null
  error: string | null
  history: ManagedAttempt[]
}

export const MANAGED_ACTIONS = ['configure', 'approve', 'enable', 'pause', 'run_now', 'revise', 'rename', 'archive', 'detach'] as const
export type ManagedAction = (typeof MANAGED_ACTIONS)[number]
export type ManagedDraft = Revision & { definition: AgentPlan }
export type ManagedRequest = {
  id: string
  action: ManagedAction
  draft: ManagedDraft
  config: ManagedConfig | null
  proposed?: ManagedDraft
  enable?: boolean
  replace?: { draft: ManagedDraft; config: ManagedConfig }
  timeZone: string
}
export type ManagedConversation = { drafts: ManagedDraft[]; request: ManagedRequest | null }

export interface ManagedBridge {
  conversation(runId: string): Promise<ManagedConversation>
  answer(runId: string, requestId: string, accept: boolean): Promise<void>
  state(draft: Revision, conversationRunId?: string): Promise<ManagedState>
  chooseFolder(): Promise<string | null>
  reviewFolder(folder: string): Promise<ManagedProject>
  configure(draft: Revision, token: string | null, config: ManagedConfig, expectedProject?: ManagedProject): Promise<void>
  schedule(draft: Revision, token: string, enabled: boolean): Promise<void>
  runNow(draft: Revision, token: string): Promise<void>
  resetSession(draft: Revision, token: string): Promise<void>
}
