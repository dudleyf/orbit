import { isRecord } from './guards'

export const DELEGATION_KEY = 'delegation'
export const delegationRunKey = (id: string): string => `delegation.run.${id}`
export const STRATEGIES = ['off', 'conservative', 'balanced', 'economy'] as const
export type DelegationStrategy = (typeof STRATEGIES)[number]
export const isDelegationStrategy = (value: unknown): value is DelegationStrategy => STRATEGIES.some((s) => s === value)
export const WORKER_ROLES = ['execute', 'review'] as const
export const DELEGATION_ROLES = ['lead', ...WORKER_ROLES] as const
export type DelegationRole = (typeof DELEGATION_ROLES)[number]

export interface DelegationSettings {
  strategy: DelegationStrategy
  crossProvider: boolean
  /** Exact picker keys. Discovery must never opt a new model or route into delegation. */
  roles: Record<string, DelegationRole[]>
}

export function parseDelegation(raw: string | null): DelegationSettings {
  if (raw === null) return {
    strategy: 'off',
    crossProvider: true,
    roles: {
      'claude-opus-5-5': ['lead', 'execute', 'review'],
      'claude-sonnet-5-5': ['execute'],
      'gpt-6.3-astra': ['lead', 'execute', 'review'],
      'gpt-6.2-astra': ['lead', 'execute', 'review'],
      'gpt-6.2-sol': ['execute'],
    },
  }
  let saved: unknown
  try {
    saved = JSON.parse(raw)
  } catch {
    saved = null
  }
  if (!isRecord(saved) || !isDelegationStrategy(saved.strategy) || typeof saved.crossProvider !== 'boolean' || !isRecord(saved.roles)) {
    return { strategy: 'off', crossProvider: false, roles: {} }
  }
  const roles = Object.fromEntries(Object.entries(saved.roles).flatMap(([key, list]) =>
    Array.isArray(list) ? [[key, list.filter((r): r is DelegationRole => DELEGATION_ROLES.some((role) => role === r))]] : [],
  ))
  return { strategy: saved.strategy, crossProvider: saved.crossProvider, roles }
}

export function delegationRoles(settings: DelegationSettings, key: string): DelegationRole[] {
  return Object.hasOwn(settings.roles, key) ? settings.roles[key]! : []
}
