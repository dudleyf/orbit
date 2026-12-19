/**
 * Orbit's main entry. Started in keeper mode (`--orbit-keeper <mode> [config]`, ./keeper/mode), the binary runs only
 * that run keeper or the Codex watcher, out of the Dock, and exits with its code; nothing of the app loads. Any other
 * launch is the app (./app). The choice comes first, before any of the app's modules load.
 */
import { app, dialog, protocol } from 'electron'
import { ATTACHMENT_SCHEME } from '../shared/attachments'
import { LOCAL_IMAGE_SCHEME } from '../shared/localImages'
import { localAcceptancePaths } from './plugins/acceptanceMode'
import { PLUGIN_SCHEME } from './plugins/protocol'
import { errorMessage } from '../shared/errors'
import { dispatchMain, keeperLauncher } from './keeper/mode'

dispatchMain(process.argv, {
  prepareKeeper: (profileDir, switches) => {
    // Background only, before anything shows: no Dock icon, no menu bar, never activated. The packaged keeper bundle
    // says so in its Info.plist (LSBackgroundOnly), which hiding the Dock icon would turn into a UI element.
    app.setActivationPolicy('prohibited')
    for (const [name, value] of switches) app.commandLine.appendSwitch(name, value)
    app.setPath('userData', profileDir)
  },
  runKeeper: (keeper) => {
    import('./keeper/keeper').then(
      (k) => k.runKeeper(keeper, keeperLauncher(process.execPath, app.isPackaged), (code) => app.exit(code)),
      (err: unknown) => {
        console.error(`[keeper] could not load: ${errorMessage(err)}`)
        app.exit(1)
      },
    )
  },
  startApp: () => {
    // Register before Electron is ready, including when fixture startup defers loading Orbit.
    protocol.registerSchemesAsPrivileged([
      { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true } },
      { scheme: ATTACHMENT_SCHEME, privileges: { standard: true, secure: true } },
      { scheme: LOCAL_IMAGE_SCHEME, privileges: { standard: true, secure: true } },
    ])
    const start = async () => {
      const fixture = localAcceptancePaths(process.env, process.argv)
      if (fixture) {
        process.env['ORBIT_HOME'] = fixture.data
        app.setName('Orbit Plugin Acceptance')
        app.setPath('userData', fixture.electron)
        app.setPath('sessionData', fixture.electron)
        try {
          // Electron needs the account home for native Keychain initialization. Orbit loads
          // after the switch because some provider modules resolve their home at import time.
          await app.whenReady()
          const { safeStorage } = await import('electron')
          await safeStorage.isAsyncEncryptionAvailable()
        } finally {
          process.env.HOME = fixture.home
          app.setPath('home', fixture.home)
          app.setPath('appData', fixture.home)
        }
      }
      await import('./app')
    }
    // A throw while the app loads is shown, as Electron shows one thrown by a main entry, rather than lost.
    start().catch((err: unknown) => {
      console.error(err)
      dialog.showErrorBox('Orbit could not start', errorMessage(err))
      app.exit(1)
    })
  },
})
