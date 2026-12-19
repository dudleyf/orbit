import { useEffect, useState } from 'react'
import { errorMessage } from '../../shared/errors'
import type { ManagedBridge, ManagedState } from '../../shared/managedRuns'
import type { Revision } from '../../shared/portableAgents'
import type { OrbitBridge } from '../../shared/types'

export function useManagedState(api: ManagedBridge, draft: Revision, onChange: OrbitBridge['onChange'], runId?: string) {
  const { id, revision } = draft
  const key = id + ':' + revision + ':' + (runId ?? '')
  const [loaded, setLoaded] = useState<{ key: string; state: ManagedState }>()
  const [failure, setFailure] = useState<{ key: string; message: string }>()
  useEffect(() => {
    let generation = 0
    let hasSession = false
    const refresh = () => {
      const n = ++generation
      void api.state({ id, revision }, runId).then((next) => {
        if (n !== generation) return
        hasSession = next.runId !== null
        setLoaded({ key, state: next })
        setFailure(undefined)
      }, (err) => {
        if (n === generation) setFailure({ key, message: errorMessage(err) })
      })
    }
    const off = onChange((event) => {
      if (event.kind === 'managed' || event.kind === 'portable' || event.kind === 'settings' || event.kind === 'models' ||
          (hasSession && (event.kind === 'outside' || (event.kind === 'sessions' && !event.heartbeatIds)))) refresh()
    })
    refresh()
    return () => {
      ++generation
      off()
    }
  }, [api, id, revision, key, onChange, runId])
  return {
    state: loaded?.key === key ? loaded.state : null,
    readError: failure?.key === key ? failure.message : null,
  }
}
