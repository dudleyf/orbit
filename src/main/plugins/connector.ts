import { isRecord, isUuid, trimmedText } from '../../shared/guards'
import { LinearAccessError, identity, readError, workspaceSlug } from '../linear/parse'
import { connectLinear, type Tool } from '../linear/reader'
import { openAppServer } from '../providers/codex/appServer'
import { linearProfile, type Account } from './linearProfile'
import { ReadDenied } from './profiles'

type Session = Awaited<ReturnType<typeof connectLinear>>

/** Check the full catalog at both ends of a read. Link IDs never leave this closure. */
function connection(tools: Session['tools'], required: Tool[]) {
  let link: string | undefined
  for (const name of required) {
    const tool = tools?.[name]
    if (!tool) throw new LinearAccessError('unavailable', 'unavailable')
    const meta = tool._meta
    const hints = tool.annotations
    if (tool.name !== name || !isRecord(hints) || hints.readOnlyHint !== true || hints.destructiveHint !== false ||
      !isRecord(meta) || !trimmedText(meta.connector_id) || !trimmedText(meta.link_id)) throw new ReadDenied()
    const current = JSON.stringify([meta.connector_id, meta.link_id])
    if (link && current !== link) throw new ReadDenied()
    link = current
  }
  return link
}

async function account(session: Session): Promise<Account> {
  const [workspace, user] = await Promise.all([
    session.call('linear.get_workspace', {}),
    session.call('linear.get_user', { query: 'me' }),
  ])
  if ([workspace, user].some(row => !isUuid(row.id) || ('isActive' in row && row.isActive !== true))) throw new ReadDenied()
  return { workspaceId: identity(workspace), userId: identity(user), workspaceSlug: workspaceSlug(workspace) }
}

export type Connector = {
  connect(): Promise<Account>
  verify(): Promise<void>
  read(input: unknown): Promise<unknown>
}

class MissingItem extends Error {}

/** Construct only for a consented activation. The host revokes its signal on close, disable or update.
 * The activation owns exactly one ephemeral app-server. No guest-provided code or profile runs here. */
export function createConnector(binary: () => Promise<string | null>, signal: AbortSignal, checkAccess?: () => void): Connector {
  const profile = linearProfile()
  const revoked = new AbortController()
  const stop = AbortSignal.any([signal, revoked.signal])
  let opening: ReturnType<typeof open> | undefined

  function allowed() {
    stop.throwIfAborted()
    checkAccess?.()
  }

  async function open() {
    const bin = await binary()
    allowed()
    if (!bin) throw new LinearAccessError('unavailable', 'unavailable')
    const server = await openAppServer(bin, stop, 'Orbit only reads Linear')
    const close = () => { void server.close().catch(() => {}) }
    if (stop.aborted) {
      close()
      throw new ReadDenied()
    }
    stop.addEventListener('abort', close, { once: true })
    try {
      allowed()
      const session = await connectLinear(server.rpc, server.cwd, stop)
      allowed()
      const link = connection(session.tools, profile.tools)
      const expected = await account(session)
      return { session, link, expected }
    } catch (error) {
      stop.removeEventListener('abort', close)
      if (!stop.aborted) close()
      throw error
    }
  }

  stop.addEventListener('abort', profile.clear, { once: true })

  async function guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      allowed()
      const result = await run()
      allowed()
      return result
    } catch (error) {
      if (stop.aborted) throw new ReadDenied()
      if (error instanceof MissingItem) throw new Error('missing')
      const failure = error instanceof LinearAccessError ? error : readError(error instanceof Error ? error.message : '')
      if (error instanceof ReadDenied || failure instanceof LinearAccessError) {
        revoked.abort()
        throw new Error(failure instanceof LinearAccessError ? failure.kind : 'denied')
      }
      throw new Error('transient')
    }
  }

  async function check() {
    if (!opening) throw new ReadDenied()
    const { session, link, expected } = await opening
    allowed()
    const [tools, actual] = await Promise.all([session.catalog(), account(session)])
    if (connection(tools, profile.tools) !== link || actual.workspaceId !== expected.workspaceId ||
      actual.userId !== expected.userId || actual.workspaceSlug !== expected.workspaceSlug) throw new ReadDenied()
    allowed()
    return { session, expected }
  }

  return {
    connect: () => guard(async () => {
      if (opening) return { ...(await check()).expected }
      opening = open().catch(error => {
        opening = undefined
        throw error
      })
      return { ...(await opening).expected }
    }),
    verify: () => guard(async () => { await check() }),
    read: (input: unknown) => guard(async () => {
      const request = profile.request(input)
      const { operation, args } = request
      const { session, expected } = await check()
      allowed()
      // The verified account already contains the only approved workspace and self fields.
      if (operation === 'get_user' || operation === 'get_workspace') return profile.projectResponse(request, {}, expected)
      const data = await session.call(`linear.${operation}`, args).catch(error => {
        if (error instanceof LinearAccessError && error.itemOnly &&
          (operation === 'get_issue' || operation === 'get_project' || operation === 'list_comments')) {
          return null
        }
        throw error
      })
      // An inaccessible item is local only if the account and link remain valid.
      await check()
      if (!data) throw new MissingItem()
      return profile.projectResponse(request, data, expected)
    }),
  }
}
