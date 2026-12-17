import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog, safeStorage, type MenuItemConstructorOptions } from 'electron'
import { stmt } from '../store/db'
import { getRun } from '../store/runs'
import { MobileHost, mobilePipe } from './host'
import { type MobileDeps, mobileTitle, selected, targetOf } from './run'

export function mobileMenu(deps: MobileDeps) {
  const { db } = deps
  const bin = join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'), 'bin')
  if (!app.isPackaged && !existsSync(join(bin, 'orbit-mobile'))) return
  const host = new MobileHost(deps, safeStorage, pairing => mobilePipe(bin, pairing), () => {
    void dialog.showMessageBox({ message: 'Orbit Mobile couldn’t connect', detail: 'Check the network, Keychain and selected session. Try again from Orbit’s menu bar.' })
  })
  host.start()
  function submenu(): MenuItemConstructorOptions[] {
    const state = host.state
    if (state !== 'off') {
      const run = host.target && host.target !== 'home' && getRun(db, host.target.id)
      return [
        { label: state === 'offline' ? 'Connection unavailable' : state === 'connecting' ? 'Connecting…' : 'iPhone paired', enabled: false },
        ...(host.target === 'home' ? [{ label: 'Orbit Home', enabled: false }] : []),
        ...(run ? [{ label: mobileTitle(run), enabled: false }] : []),
        ...(state === 'offline' ? [{ label: 'Reconnect', click: () => host.start() }] : []),
        { label: state === 'connecting' ? 'Cancel connection' : 'Revoke iPhone access', click: () => {
          try { host.revoke() } catch { dialog.showErrorBox('Mobile access stopped', 'Could not remove the saved pairing. Try revoking access again before restarting Orbit.') }
        } },
      ]
    }
    const rows = stmt(db, `SELECT id FROM runs WHERE provider='claude' AND origin='orbit' AND done_at IS NULL
      AND native_ref IS NOT NULL ORDER BY coalesce(last_event_at, started_at) DESC LIMIT 30`).all()
    const items: MenuItemConstructorOptions[] = []
    for (const row of rows) {
      const run = getRun(db, String(row.id))
      const target = run && targetOf(run)
      if (!run || !target || !selected(deps, target, run)) continue
      const title = mobileTitle(run)
      items.push({ label: title.replace(/\s+/g, ' '), click: async () => {
        const { response } = await dialog.showMessageBox({
          message: 'Pair an iPhone with this Claude session?',
          detail: [title, target.folder, 'The phone can read recent messages, send replies and answer one-time Bash requests. Claude can act with this session’s current permissions.',
            'Orbit uses Tailcat’s encrypted network and public relay. Access resumes when Orbit restarts. Revoke it in this menu.'].join('\n\n'),
          buttons: ['Show QR code', 'Cancel'], defaultId: 1, cancelId: 1,
        })
        if (response === 0) host.start(target)
      } })
      if (items.length === 10) break
    }
    return [
      { label: 'Pair iPhone with Orbit Home…', click: async () => {
        const { response } = await dialog.showMessageBox({
          message: 'Give this iPhone access to Orbit Home?',
          detail: [
            'This phone can read and reply to current and future single-folder Auto sessions started in Orbit with Claude, Codex and Gemini. It can answer supported one-time Claude requests.',
            'It can also start Auto sessions in those projects or Scratch. Agents may run commands without asking.',
            'Orbit uses Tailcat’s encrypted network and public relay. Access resumes after restart. Revoke it from this menu.',
          ].join('\n\n'),
          buttons: ['Show QR code', 'Cancel'], defaultId: 1, cancelId: 1,
        })
        if (response === 0) host.start('home')
      } },
      { type: 'separator' },
      { label: items.length ? 'Or share one Claude session' : 'Single-session sharing requires Claude Auto', enabled: false },
      ...items,
    ]
  }
  return {
    item: (): MenuItemConstructorOptions => ({ label: 'Orbit Mobile', submenu: submenu() }),
    stop: () => host.stop(),
  }
}
