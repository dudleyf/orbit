import { useEffect, useState } from 'react'

const isAttended = (): boolean => document.visibilityState === 'visible' && document.hasFocus()

/** Whether the window is visible and focused, re-checked as either changes. With useCovered, whether output counts as seen. */
export function useAttended(): boolean {
  const [attended, setAttended] = useState(isAttended)
  useEffect(() => {
    const update = () => setAttended(isAttended())
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  return attended
}

/** Visible windows keep their sessions current even while another app has focus. */
export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(document.visibilityState === 'visible')
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return visible
}
