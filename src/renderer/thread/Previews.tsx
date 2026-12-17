import { Button, Text } from '@orbit/design-system'
import { useEffect, useState } from 'react'
import { errorMessage } from '../../shared/errors'
import type { OrbitBridge } from '../../shared/types'
import type { SessionRef } from '../../shared/thread'
import type { Preview } from '../../shared/shell'

export function Previews({ bridge, session }: { bridge: OrbitBridge; session: SessionRef }) {
  const [previews, setPreviews] = useState<Preview[]>([])
  // One outstanding scan, independent of terminal output. No process reads while hidden.
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    let scanning = false
    const scan = async () => {
      clearTimeout(timer)
      if (scanning || document.hidden) return
      scanning = true
      const next = await bridge.sessions.previews(session).catch(() => [])
      scanning = false
      if (!live) return
      setPreviews((old) => JSON.stringify(old) === JSON.stringify(next) ? old : next)
      timer = setTimeout(scan, 3000)
    }
    void scan()
    document.addEventListener('visibilitychange', scan)
    return () => {
      live = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', scan)
    }
  }, [bridge, session])
  const [error, setError] = useState('')
  if (!previews?.length) return null
  return <div style={{ display: 'flex', flexWrap: 'wrap', maxHeight: 72, overflow: 'auto' }}>
    {previews.map((preview) => (
      <Button key={preview.address} size="xs" hierarchy="ghost" title="Open local port in browser. Option-click for HTTPS."
        onClick={(e) => {
          setError('')
          void bridge.sessions.openPreview(session, preview, e.altKey).catch((err: unknown) => setError(errorMessage(err)))
        }}>Preview · {preview.address}</Button>
    ))}
    {error && <Text tone="system-destructive" variant="body-xs" role="alert">{error}</Text>}
  </div>
}
