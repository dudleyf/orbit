import type { UpdateState } from '../shared/types'
import { shouldDownload } from '../shared/updates'
import { errorMessage } from '../shared/errors'

/** How often a running Orbit looks for an update after the one at launch. */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

/** Orbit's window coming to the front looks for an update only when the last look is at least this old. */
export const FOCUS_CHECK_GAP_MS = 10 * 60 * 1000

/** What a check tells: whether the newest release is newer than the running Orbit, and which version it is. */
interface CheckResult {
  isUpdateAvailable: boolean
  updateInfo: { version: string }
}

/**
 * The part of electron-updater's autoUpdater Orbit uses, so tests pass a fake. Its feed is the `publish:` block of
 * electron-builder.yml (written into the app as app-update.yml), whose newest release is what a check finds. Orbit
 * downloads it itself (autoDownload off), and the downloaded update installs on quit.
 */
export interface AutoUpdaterLike {
  autoDownload: boolean
  /** Null when updates are off in this copy (not the packaged app). */
  checkForUpdates(): Promise<CheckResult | null>
  /** Downloads the release the last check found; a download already under way is joined, not started again. */
  downloadUpdate(): Promise<unknown>
  quitAndInstall(): void
  /** The release is downloaded; Squirrel.Mac then stages it, which `Staging` tells. */
  on(event: 'update-downloaded', listener: (info: { version: string }) => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
}

/**
 * Electron's own autoUpdater (Squirrel.Mac), which electron-updater hands each download to: its `update-downloaded`
 * says the download is staged, so a restart installs it (until then a restart would install whatever was staged
 * before), and its `error` is Squirrel's own, staging's or the install's, never a check's or a download's.
 */
export interface Staging {
  on(event: 'update-downloaded', listener: () => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
}

export interface UpdaterDeps {
  /** The update's state changed: a download started or ended, or the downloaded update was dropped. */
  onChange(state: UpdateState): void
  /** Quits Orbit the way Cmd+Q does, through the quit guard (app.quit). */
  quit(): void
  /** A version-specific, user-facing confirmation for a connector request. */
  confirmRestart(version: string, signal?: AbortSignal): Promise<boolean>
  /** The quit guard waits for idle after confirmation, and calls cancel if the request is superseded. */
  restartWhenIdle(cancel: () => void): void
  /**
   * The install failed. It starts only once the quit guard prepared the quit (the runs let go, new starts refused), so
   * Orbit cannot carry on: it says why, then quits.
   */
  onInstallFailed(message: string): void
  /**
   * A restart Chad asked for will not happen after all, before its install started: the quit guard stands down
   * (QuitGuard.standDown).
   */
  onRestartAbandoned(): void
  log(message: string): void
}

interface StagedUpdate {
  version: string
  valid: boolean
}
type Restart = { kind: 'manual' | 'installing' } | { kind: 'idle'; offer: StagedUpdate }

/**
 * The packaged app's updates: a check at start(), every four hours, when Orbit's window comes to the front (at most once
 * every ten minutes), and when Chad asks (checkNow). A check finds the newest published release, never just the next
 * one, and downloads it when it is newer than the running Orbit and the downloaded update, so a newer release replaces
 * an update downloaded earlier and the next restart installs the newest. One download runs at a time: a newer release
 * found meanwhile is looked for again once it settles. An update is ready only once Squirrel.Mac staged it. It installs
 * when Orbit quits, or now through install() ("Restart to update"). Any `error` is logged once (electron-updater passes
 * Squirrel's on too); a download's or a staging's failure is kept to show (state().failed). Only Squirrel's own errors
 * touch a restart: once its install started they say it failed, and before that, with nothing staging, they drop the
 * update and the restart. A check or download failing meanwhile leaves the restart be.
 *
 * Accepted electron-updater limitation: once quitAndInstall() waits on Squirrel.Mac, a staging that fails and a later
 * check that stages can still restart Orbit through MacUpdater's own listener.
 */
export class Updater {
  /** Only native staging certifies the offer. A subsequent Squirrel error makes an exact restart unsafe. */
  private staged: StagedUpdate | null = null
  /** The version being downloaded, until Squirrel staged it or it failed; null when none is. */
  private downloading: string | null = null
  /** The version electron-updater finished downloading, which Squirrel is staging; null when none is. */
  private fetched: string | null = null
  /** Why the last download failed; null once another starts or none did. */
  private failed: string | null = null
  /** A check found a release newer than the one downloading: look again once that download settles. */
  private newerSeen = false
  /** When the last check started (epoch ms). */
  private lastCheck = -Infinity
  private timer: NodeJS.Timeout | null = null
  private restart: Restart | null = null
  private confirming = false
  private disposed = false

  constructor(
    private readonly updater: AutoUpdaterLike,
    private readonly staging: Staging,
    private readonly deps: UpdaterDeps,
  ) {}

  state(): UpdateState {
    return { ready: this.staged?.version ?? null, downloading: this.downloading, failed: this.failed }
  }

  get stagedVersion(): string | null {
    return this.staged?.valid ? this.staged.version : null
  }

  get restartRequestedVersion(): string | null {
    return this.restart?.kind === 'idle' ? this.restart.offer.version : null
  }

  start(): void {
    this.updater.autoDownload = false
    this.updater.on('update-downloaded', (info) => {
      this.fetched = info.version
    })
    this.staging.on('update-downloaded', () => {
      if (this.fetched === null) return
      const version = this.fetched
      this.fetched = null
      this.staged = { version, valid: true }
      if (this.restart?.kind === 'idle') this.abandonRestart()
      this.settle(version, null)
    })
    this.updater.on('error', (err) => this.deps.log(`[orbit] update failed: ${errorMessage(err)}`))
    this.staging.on('error', (err) => {
      const message = errorMessage(err)
      // The install Chad asked for failed: the update and the restart go.
      if (this.restart?.kind === 'installing' || this.restart?.kind === 'idle') return this.dropRestart(message)
      if (this.staged) this.staged = { ...this.staged, valid: false }
      // Squirrel was staging a newer download, fetched in full (its download already resolved): that download failed.
      if (this.fetched !== null) {
        const version = this.fetched
        this.fetched = null
        return this.settle(version, `Orbit ${version} did not download: ${message}`)
      }
      // Squirrel was still fetching one: the download's own rejection settles it. Otherwise the staged update is in doubt:
      // a restart waiting on the quit guard does not go into it (with none asked it stays on offer, as before).
      if (this.restart?.kind === 'manual' && this.downloading === null) this.dropRestart(message)
    })
    this.checkIfStale()
    this.timer = setInterval(() => this.checkIfStale(), CHECK_INTERVAL_MS)
  }

  /** Looks for the newest release now (Chad asked) and starts downloading it. Rejects with why when the check fails. */
  async checkNow(): Promise<UpdateState> {
    // A restart into the downloaded update is under way: nothing newer is fetched over it.
    if (this.restart || this.disposed) return this.state()
    this.lastCheck = Date.now()
    const result = await this.updater.checkForUpdates()
    if (this.restart || this.disposed) return this.state()
    if (result === null) throw new Error('Updates come only with the packaged app')
    const latest = result.updateInfo.version
    const state = this.state()
    // Retry an invalidated offer at the same version without allowing a downgrade.
    if (this.staged?.valid === false && latest === state.ready) state.ready = null
    if (shouldDownload(latest, result.isUpdateAvailable, state)) {
      // electron-updater joins a download under way rather than starting another, so a newer one waits for it.
      if (this.downloading === null) void this.download(latest)
      else this.newerSeen = true
    }
    return this.state()
  }

  /**
   * Looks again unless the last look of any kind began under ten minutes ago: when Orbit's window comes to the front, and
   * on the four-hour timer (so it does not look again right after a focus or a manual check). Nobody waits on it: a
   * failure is also emitted as 'error', which logs it.
   */
  checkIfStale(): void {
    if (!this.disposed && Date.now() - this.lastCheck >= FOCUS_CHECK_GAP_MS) this.checkNow().catch(() => {})
  }

  /** Chad asked to restart into the update: Orbit quits through the quit guard, and installOnQuit takes it from there. */
  install(): void {
    if (this.disposed) throw new Error('Orbit is quitting')
    if (!this.staged) throw new Error('No update is downloaded yet')
    this.restart = { kind: 'manual' }
    this.deps.quit()
  }

  /** An exact, staged release can restart only after local confirmation and the quit guard's idle check. */
  async requestRestart(version: string, signal?: AbortSignal): Promise<boolean> {
    const offer = this.staged
    const requireOffer = () => {
      if (this.disposed) throw new Error('Orbit is quitting')
      if (!offer?.valid || offer.version !== version || offer !== this.staged) {
        throw new Error('The requested version is not the staged update. Read Orbit update status and try again.')
      }
      if (this.downloading !== null || this.fetched !== null) throw new Error('An update is downloading or staging. Try again when it settles.')
      if (this.restart) throw new Error('Orbit already has a restart in progress')
      return offer
    }
    if (signal?.aborted) return false
    if (this.confirming) throw new Error('Orbit already has an update confirmation open')
    requireOffer()
    this.confirming = true
    try {
      if (!(await this.deps.confirmRestart(version, signal)) || signal?.aborted) return false
      const request = { kind: 'idle', offer: requireOffer() } as const
      this.deps.restartWhenIdle(() => {
        if (this.restart === request) this.restart = null
      })
      this.restart = request
      return true
    } finally {
      this.confirming = false
    }
  }

  /** Chad came back to Orbit before the quit went ahead: it no longer restarts into the update. */
  cancelRestart(): void {
    if (this.restart?.kind === 'manual') this.restart = null
  }

  /**
   * A quit the quit guard let through (prepared): true when it is held for the install Chad asked for. The install closes
   * the windows and quits again itself, and that quit, like any other, is false. An install that throws also holds the
   * quit, while Orbit says why before it quits (onInstallFailed).
   */
  installOnQuit(): boolean {
    const request = this.restart
    if (!request || request.kind === 'installing' || !this.staged) return false
    if (request.kind === 'idle' && (request.offer !== this.staged || this.downloading !== null)) return false
    this.restart = { kind: 'installing' }
    try {
      this.updater.quitAndInstall()
    } catch (err) {
      this.deps.log(`[orbit] restart into the update failed: ${errorMessage(err)}`)
      this.abandonRestart(errorMessage(err))
    }
    return true
  }

  /**
   * The restart into the update will not happen: the request goes. An install that had started failed after its quit was
   * prepared, so Chad hears why and Orbit quits (onInstallFailed); a restart still waiting on the quit guard just does
   * not happen, and the guard stands down.
   */
  private abandonRestart(message = ''): void {
    const installing = this.restart?.kind === 'installing'
    this.restart = null
    if (installing) this.deps.onInstallFailed(message)
    else this.deps.onRestartAbandoned()
  }

  /** Squirrel failed the update on offer: it goes, with the restart into it. */
  private dropRestart(message: string): void {
    if (this.restart?.kind === 'idle') this.failed = message
    this.staged = null
    this.changed()
    this.abandonRestart(message)
  }

  /** Orbit is quitting: no more looks, timed or on focus. */
  dispose(): void {
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
    this.disposed = true
  }

  private changed(): void {
    this.deps.onChange(this.state())
  }

  private async download(version: string): Promise<void> {
    this.downloading = version
    this.failed = null
    this.changed()
    // Its promise resolves once Squirrel has fetched it, before staging, so success settles on Staging's event. A failure
    // (Squirrel's included) rejects, and is also emitted as 'error', which logs it.
    try {
      await this.updater.downloadUpdate()
    } catch (err) {
      // Nothing failed stays fetched, so a later staging never offers it.
      if (this.fetched === version) this.fetched = null
      this.settle(version, `Orbit ${version} did not download: ${errorMessage(err)}`)
    }
  }

  /** The download of `version` ended: staged (failure null) or failed. A newer release seen meanwhile is looked for now. */
  private settle(version: string, failure: string | null): void {
    if (this.downloading === version) this.downloading = null
    this.failed = failure
    this.changed()
    if (!this.newerSeen || this.disposed) return
    this.newerSeen = false
    this.checkNow().catch(() => {})
  }
}
