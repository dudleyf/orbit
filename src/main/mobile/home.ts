import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { arrangeBoard, boardFamilies, childPinKey, sessionToOpen } from '../../shared/board'
import { isRecord } from '../../shared/guards'
import { defaultEffort, effectiveModelVisibility, effortsFor, listedModels, MODELS_SHOWN_KEY, parseShown, visibleChoice } from '../../shared/models'
import { familyMembers, rowTitle } from '../../shared/outside'
import { isScratchName, SCRATCH } from '../../shared/thread'
import { CLI_PROVIDERS, type Provider, type Run } from '../../shared/types'
import { runRows } from '../outside/file'
import { heldOnBoard, startSession } from '../sessions'
import { boardLayout } from '../store/board'
import { stmt } from '../store/db'
import { externalSessionsOfRuns } from '../store/external'
import { getRun, listBoardRuns } from '../store/runs'
import { getSetting } from '../store/settings'
import { attachmentHashInput, mobileAttachmentSupport, mobileMessage } from './message'
import { type MobileDeps, mobileRun, selected, targetOf } from './run'

const sections = { needs_you: 'Needs you', working: 'Working', recent: 'Recent · Idle', previous: 'Previous work' }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url')
const permissions = 'Auto · Agents can run some actions without asking.'
const denied = { status: 'denied' }
const unavailable = { status: 'unavailable' }

// A card can move between columns or groups without changing its identity. A
// replaced conversation or project must never receive its predecessor's draft.
function cardId(run: Run) {
  return run.id + ':' + digest([run.provider, run.nativeRef, run.folder])
}

// A truncated label must still decode as a Swift string.
function boardLabel(text: string, limit: number) {
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')
}

function choices(deps: MobileDeps) {
  const { db } = deps
  const saved = deps.startingChoice?.()
  const available = (provider: Provider) => deps.providerShown?.(provider) !== false
  const shown = effectiveModelVisibility(parseShown(getSetting(db, MODELS_SHOWN_KEY)),
    !available('claude'), !available('gemini'), saved?.provider === 'gemini' ? saved.model : undefined)
  const preferred = saved && visibleChoice(saved, shown, available)
  const options = CLI_PROVIDERS.flatMap(provider => {
    if (!available(provider)) return []
    const keep = preferred?.provider === provider ? preferred.model : undefined
    return listedModels(provider, shown, keep).filter(m => !m.route && !m.retired).map(m => {
      const first = m.id === keep
      const effort = first ? preferred!.effort : defaultEffort(m.id, provider)
      const fast = first && !!preferred?.fast
      const label = m.label + (provider === 'gemini' ? ' · Gemini' : '') + (fast ? ' · Fast' : '')
      const efforts = [...effortsFor(m.id, provider)]
      if (effort === null && efforts.length) efforts.unshift('Default')
      const wire = { id: digest([provider, m.id, fast]), label, efforts, effort: effort ?? (efforts.length ? 'Default' : '') }
      return { provider, model: m.id, first, fast, wire }
    }).sort((a, b) => Number(b.first) - Number(a.first)).slice(0, 16)
  }).sort((a, b) => Number(b.first) - Number(a.first))
  const models = options.map(m => m.wire)
  return { options, models, revision: digest([models, permissions]) }
}

function projects(deps: MobileDeps, runs: Run[]) {
  const folders = new Set<string>()
  for (const run of runs) if (!isScratchName(basename(run.folder))) folders.add(run.folder)
  const saved = getSetting(deps.db, 'composer.folder')
  const list = [...folders, SCRATCH].sort((a, b) => Number(b === saved) - Number(a === saved))
  const recent = list.slice(0, 16)
  if (!recent.includes(SCRATCH)) recent.push(SCRATCH)
  return recent.map(folder => ({
    folder, id: digest(folder), label: folder === SCRATCH ? 'Scratch' : folder.replace(deps.home + '/', '~/'),
  }))
}

function eligible(deps: MobileDeps, folder?: string) {
  const { db } = deps
  const visible = new Set<Provider>(CLI_PROVIDERS.filter(provider => deps.providerShown?.(provider) !== false))
  const ids = stmt(db, `SELECT id FROM runs WHERE origin='orbit' AND done_at IS NULL
    AND native_ref IS NOT NULL AND (? IS NULL OR folder=?)`).all(folder ?? null, folder ?? null).map(r => String(r.id))
  if (!ids.length) return []
  const sessions = externalSessionsOfRuns(db, ids)
  return listBoardRuns(db, ids).filter(({ run }) =>
    targetOf(run, true) && visible.has(run.provider) && !heldOnBoard(deps, run, sessions.get(run.id) ?? null))
}

function board(deps: MobileDeps, offset: unknown = 0) {
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return denied
  const runs = eligible(deps)
  const byId = new Map(runs.map(entry => [entry.run.id, entry]))
  const layout = boardLayout(deps.db)
  const rows = runRows(deps.db, deps.home, deps.sources, { placementOnly: true }, runs)
  const families = boardFamilies(rows, layout, Date.now())
  const lanes = Object.values(sections)
  const cards = arrangeBoard(families, layout)
    .flatMap(card => {
      const first = sessionToOpen(card)
      const members = card.kind === 'session' ? [card.family] : card.members
      const group = card.kind === 'group' ? card.group.label : undefined
      return members.flatMap(family => {
        // Only link to a root that survived mobile eligibility and board placement.
        const root = byId.get(family.row.id)!.run
        const rootId = cardId(root)
        const rootTitle = boardLabel(rowTitle(family.row), 140)
        return familyMembers(family).map(member => ({ ...member, root, rootId, rootTitle }))
      }).sort((a, b) => Number(b.row === first) - Number(a.row === first))
        .map(({ row, placement, root, rootId, rootTitle }) => {
          const { run, parentRef } = byId.get(row.id)!
          const isRoot = run === root
          const parentTitle = isRoot ? undefined : rootTitle
          const groupLabel = group ?? parentTitle
          return {
            session: isRoot ? rootId : cardId(run), parent: isRoot ? undefined : rootId,
            parentTitle, sideSession: parentRef ? true : undefined,
            differentFolder: run.folder !== root.folder ? true : undefined,
            section: sections[placement.column], pinned: card.pinned || layout.pinned.includes(childPinKey(row.cardKey)),
            title: isRoot ? rootTitle : boardLabel(rowTitle(row), 140),
            folder: isScratchName(basename(run.folder)) ? 'Scratch' : boardLabel(basename(run.folder), 80),
            group: groupLabel === undefined ? undefined : boardLabel(groupLabel, 80),
            detail: placement.reason ? (placement.reason === 'approval' ? 'Approval' : 'Question') : '',
          }
        })
    })
    .sort((a, b) => lanes.indexOf(a.section) - lanes.indexOf(b.section) || Number(b.pinned) - Number(a.pinned))
  const { models, revision } = choices(deps)
  const available = projects(deps, runs.map(({ run }) => run)).map(({ id, label }) => ({ id, label }))
  const page = { status: 'ok', ...mobileAttachmentSupport, projects: available, models, revision, permissions, cards: cards.slice(offset, offset + 30), more: false }
  while (Buffer.byteLength(JSON.stringify(page)) > 64_000) {
    if (page.cards.length < 2) return unavailable
    page.cards.pop()
  }
  page.more = offset + page.cards.length < cards.length
  return page
}

function startReceipt(deps: MobileDeps, id: string, hash?: string) {
  const prior = stmt(deps.db, 'SELECT hash, status, card FROM mobile_starts WHERE id=?').get(id)
  if (!prior) return
  if (hash && hash !== prior.hash) return { status: 'conflict' }
  if (prior.status !== 'accepted') return { status: String(prior.status) }
  return { status: 'accepted', session: String(prior.card) }
}

// Reserve before awaiting any provider, then link the receipt and the new
// card in one transaction. A crash mid-launch never creates a second card.
async function start(deps: MobileDeps, raw: Record<string, unknown>, id: string, active: () => boolean) {
  const { text, model, project, effort, revision } = raw
  const message = mobileMessage(text, raw.images)
  if (!message || typeof effort !== 'string') return { status: 'invalid' }
  const hash = digest([text, model, project, effort, revision, ...attachmentHashInput(message.images)])
  const prior = startReceipt(deps, id, hash)
  if (prior) return prior
  const choicesNow = choices(deps)
  const option = choicesNow.options.find(o => o.wire.id === model)
  const place = projects(deps, eligible(deps).map(r => r.run)).find(p => p.id === project)
  if (!place || !option || choicesNow.revision !== revision ||
      (option.wire.effort !== effort && !option.wire.efforts.includes(effort))) return { status: 'stale' }
  const { db } = deps
  let refused = false
  let created: string | undefined
  const guard = () => {
    if (!active() || choices(deps).revision !== revision ||
        (place.folder !== SCRATCH && !eligible(deps, place.folder).some(({ run }) => run.id !== created))) {
      refused = true
      throw new Error('Mobile access changed')
    }
  }
  stmt(db, "INSERT INTO mobile_starts(id,hash,status) VALUES(?,?,'unknown')").run(id, hash)
  try {
    const run = await startSession(deps, {
      provider: option.provider, model: option.model, fast: option.fast, effort: effort && effort !== 'Default' ? effort : null,
      folder: place.folder, permissionProfile: 'auto', ...message,
    }, undefined, run => {
      guard()
      stmt(db, 'UPDATE mobile_starts SET run_id=? WHERE id=?').run(run.id, id)
      created = run.id
    }, { beforeFirstWrite: guard })
    if (!active()) return denied
    if (!run.nativeRef) return { status: 'unknown' }
    const session = cardId(run)
    stmt(db, "UPDATE mobile_starts SET status='accepted',card=? WHERE id=?").run(session, id)
    return { status: 'accepted', session }
  } catch {
    if (!active()) return denied
    if (created && !refused) return { status: 'unknown' }
    stmt(db, "UPDATE mobile_starts SET status='failed' WHERE id=?").run(id)
    return { status: 'failed' }
  }
}

export function mobileHome(deps: MobileDeps, peer: string, active: () => boolean) {
  return async (sender: string, raw: unknown) => {
    if (!active() || sender !== peer || !isRecord(raw)) return denied
    const { action, session, id } = raw
    if (session === undefined) {
      if (action === 'read') return board(deps, raw.offset)
      if (typeof id !== 'string' || !id || id.length > 80) return denied
      if (action === 'start') return start(deps, raw, id, active)
      if (action === 'receipt') return startReceipt(deps, id) ?? { status: 'missing' }
      return denied
    }
    if (typeof session !== 'string') return denied
    const run = getRun(deps.db, session.split(':')[0]!)
    const target = run && targetOf(run, true)
    if (!target || !run || cardId(run) !== session || !selected(deps, target, run, true)) return unavailable
    return mobileRun(deps, target, peer, active, session)(sender, raw)
  }
}
