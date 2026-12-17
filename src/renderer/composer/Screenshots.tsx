import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { OrbitBridge } from '../../shared/types'

interface Screenshots {
  clipboard?: () => Promise<File>
  last(): Promise<File | null>
}

const Screenshots = createContext<Screenshots>({
  last: async () => { throw new Error('No screenshots found on your Desktop.') },
})
export const useScreenshots = () => useContext(Screenshots)

const png = (bytes: ArrayBuffer) => new File([bytes], 'Screenshot.png', { type: 'image/png' })

/** One clipboard listener per window. The Desktop is read only on a menu selection. */
export function ScreenshotProvider({ bridge, children }: { bridge: OrbitBridge; children: ReactNode }) {
  const api = bridge.screenshots
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    const source = navigator.clipboard
    let checkId = 0
    const check = () => {
      const id = ++checkId
      void api.hasClipboardImage().catch(() => false).then((has) => {
        if (id === checkId) setAvailable(has)
      })
    }
    check()
    window.addEventListener('focus', check)
    source?.addEventListener('clipboardchange', check)
    return () => {
      checkId++
      window.removeEventListener('focus', check)
      source?.removeEventListener('clipboardchange', check)
    }
  }, [api])

  const clipboard = async () => {
    try {
      return png(await api.read())
    } catch (err) {
      setAvailable(false)
      throw err
    }
  }
  const last = async () => {
    const bytes = await api.last()
    return bytes && png(bytes)
  }
  return <Screenshots.Provider value={{ clipboard: available ? clipboard : undefined, last }}>{children}</Screenshots.Provider>
}
