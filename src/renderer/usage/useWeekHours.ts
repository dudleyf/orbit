import { createContext, createElement, useCallback, useContext } from 'react'
import type { ReactNode } from 'react'
import type { WeekHours } from '../../shared/schedule'
import type { OrbitBridge } from '../../shared/types'
import { useBridgeRead } from '../state/useBridgeRead'

// Both windows move even when no sessions are running.
const REREAD_MS = 60_000
const noEvents = () => false

/** Whether two reads say the same, so a minute's read that changed nothing re-renders nothing. */
const sameHours = (a: WeekHours, b: WeekHours): boolean =>
  a.agentMs === b.agentMs && a.previousAgentMs === b.previousAgentMs &&
  a.partial === b.partial && a.previousPartial === b.previousPartial

/** Undefined outside a WeekHoursProvider; null inside one until its first read answers. */
const WeekHoursContext = createContext<WeekHours | null | undefined>(undefined)

/** Refresh every visible minute and when the window becomes visible. */
export function WeekHoursProvider({ bridge, children }: { bridge: Pick<OrbitBridge, 'hours' | 'onChange'>; children: ReactNode }) {
  const read = useCallback(() => bridge.hours.get(), [bridge])
  const hours = useBridgeRead(bridge.onChange, read, noEvents, { intervalMs: REREAD_MS, same: sameHours })
  return createElement(WeekHoursContext.Provider, { value: hours }, children)
}

/** Rolling hours from the nearest WeekHoursProvider: null before its first read answers, undefined outside one. */
export function useWeekHours(): WeekHours | null | undefined {
  return useContext(WeekHoursContext)
}
