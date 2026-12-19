import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import type { Launch, Preview, ProjectLaunch, ProjectPreview, Read } from '../../shared/linear'
import type { PluginReview } from '../../shared/types'
import { LinearAccessError } from '../linear/parse'
import { capturePages } from '../providers/codex/pages'
import { requireApproval } from './repositoryTrust'

type Reference = Preview | ProjectPreview
type Binding = {
  owner: object
  draft: PluginReview
  controller: AbortController
  isCurrent(): boolean
  expires: number
  review?: Reference['review']
  bytes?: string
  pages?: string
}

// Only one trusted composer can review a launch. Never cache the reference or instructions.
const current = new WeakMap<DatabaseSync, Binding>()
const hash = (body: string) => createHash('sha256').update(body).digest('hex')
export class StaleReview extends Error {
  constructor() { super('This review expired or changed. Review the context again before sending.') }
}
const denied = () => new LinearAccessError('denied', 'Plugin access changed. Reopen Projects to review the session.')

export function installation(db: DatabaseSync, source: string) {
  try {
    return requireApproval(db, source)
  } catch {
    throw denied()
  }
}

function check(db: DatabaseSync, binding: Binding) {
  if (installation(db, binding.draft.source) !== binding.draft.approvalRevision) throw denied()
  if (!binding.isCurrent() || current.get(db) !== binding || Date.now() >= binding.expires) throw new StaleReview()
}

function record(binding: Binding, preview: Reference, pages: string) {
  binding.review = structuredClone(preview.review)
  binding.bytes = hash(preview.body)
  binding.pages = pages
  binding.expires = Date.now() + 300_000
}

export async function prepareReview<T extends Reference>(db: DatabaseSync, owner: object, draft: PluginReview,
  load: (signal: AbortSignal) => Promise<Read<T>>, isCurrent = () => true): Promise<Read<T>> {
  try {
    if (installation(db, draft.source) !== draft.approvalRevision) throw denied()
    if (!isCurrent()) throw new StaleReview()
    clear(db)
    const binding: Binding = { owner, draft: { ...draft }, controller: new AbortController(), isCurrent, expires: Infinity }
    current.set(db, binding)
    const { result, pages } = await capturePages(() => load(binding.controller.signal))
    check(db, binding)
    if (result.kind === 'ok') record(binding, result.value, pages)
    return result
  } catch (error) {
    if (error instanceof LinearAccessError) return { kind: error.kind, message: error.message }
    return { kind: 'transient', message: new StaleReview().message }
  }
}

function clear(db: DatabaseSync) {
  const binding = current.get(db)
  current.delete(db)
  binding?.controller.abort()
}

export function discardReview(db: DatabaseSync, requestId: string) {
  if (current.get(db)?.draft.requestId === requestId) clear(db)
}

export function invalidatePluginReview(db: DatabaseSync, source: string) {
  if (current.get(db)?.draft.source === source) clear(db)
}

export function verifySend(db: DatabaseSync, owner: object | undefined, source: string, request: Launch | ProjectLaunch) {
  const binding = current.get(db)
  const { requestId, input: { provider, model } } = request
  if (!binding || binding.owner !== owner || binding.draft.requestId !== requestId ||
      binding.draft.provider !== provider || binding.draft.model !== model || binding.draft.source !== source ||
      !isDeepStrictEqual(binding.review, request.review)) throw new StaleReview()
  check(db, binding)
  let ready = false
  const sent = hash(JSON.stringify(request))
  const verify = () => {
    check(db, binding)
    if (sent !== hash(JSON.stringify(request))) throw new StaleReview()
  }
  return {
    signal: binding.controller.signal,
    check: verify,
    async replay<T extends Reference>(load: () => Promise<T>) {
      ready = false
      verify()
      const { result, pages } = await capturePages(load).catch(error => {
        if (current.get(db) === binding) clear(db)
        throw error
      })
      verify()
      const changed = binding.pages !== pages || binding.bytes !== hash(result.body) ||
        !isDeepStrictEqual(binding.review, result.review)
      if (changed) record(binding, result, pages)
      ready = !changed && (!result.missing.length || request.acceptMissing)
      return { result, changed }
    },
    commit() {
      verify()
      if (!ready) throw new StaleReview()
      current.delete(db)
    },
  }
}
