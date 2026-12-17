import type { TerminalInfo } from '../../shared/terminal'

/** How a terminal stands, in a few words; null while it runs. */
export function terminalStatus(t: TerminalInfo | null): string | null {
  if (!t || t.running) return null
  if (t.error) return t.error
  if (t.closed) return 'Ended'
  if (t.signal) return `Ended by signal ${t.signal}`
  return t.exitCode ? `Exited with code ${t.exitCode}` : 'Exited'
}
