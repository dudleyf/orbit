import type { DatabaseSync } from 'node:sqlite'
import { shell } from 'electron'
import { isRecord, isUuid } from '../../shared/guards'
import type { HomeDestination, ProjectNotice } from '../../shared/plugins/projects'
import type { SessionRef } from '../../shared/thread'
import type { OutsideRow } from '../../shared/types'
import { projectCards, type Identity } from './cards'
import { createConnector } from './connector'
import { referenceEvidence, type HomePublisher, type ReferenceAdapter } from './homeReferences'
import { projectEvidence } from './evidence'
import { projectRecords } from './records'
import { requireApproval } from './repositoryTrust'

export type ProjectHost = {
  db: DatabaseSync
  rows(): OutsideRow[]
  binary(): Promise<string | null>
  connector?: typeof createConnector
  references?: ReferenceAdapter
}

export type ProjectNavigation = Map<string, { approvalRevision: string; key: string }>

export function projectActivation(host: ProjectHost, source: string, action: SessionRef | null,
  notify: (notice: ProjectNotice) => void, navigation: ProjectNavigation, home?: HomePublisher) {
  const { db } = host
  const approvalRevision = requireApproval(db, source)
  const controller = new AbortController()
  const { signal } = controller
  const connector = (host.connector ?? createConnector)(host.binary, signal, check)
  let readSequence = 0
  let publicationSequence = 0
  let connecting = false
  let revision = 0
  let latest = ''
  let lastCheck = 0
  let busy = 0
  let state: ReturnType<typeof begin> | undefined
  function checkApproval() {
    if (requireApproval(db, source) !== approvalRevision) throw new Error('denied')
  }
  function check() {
    if (signal.aborted) throw new Error('denied')
    checkApproval()
    home?.check()
  }
  function begin(identity: Identity) {
    const records = projectRecords(db, source, identity)
    const proof = projectEvidence(identity.workspaceSlug)
    const snapshot = () => {
      const runs = new Set(db.prepare('SELECT run_id FROM plugin_origins WHERE source=?').all(source).map(row => String(row.run_id)))
      const result = projectCards(source, identity, host.rows(), revision, runs)
      const blocked = records.blocked()
      const current = records.current()
      const erased = db.prepare('SELECT 1 FROM plugin_erased WHERE source=?').get(source)
      result.snapshot.families = result.snapshot.families.filter(family =>
        !blocked.has(family.root) || !!current.book.entries[family.root])
      // A reinstall must not silently match retained conversations after erasure.
      if (erased) for (const family of result.snapshot.families) Object.assign(family.evidence, { titleFromInstruction:true, inferenceDisabled:true, checkout:undefined })
      const digest = JSON.stringify(result.snapshot.families)
      if (digest !== latest) { latest = digest; revision++ }
      result.snapshot.revision = revision
      return result
    }
    const cards = snapshot()
    let sessionRef: string | undefined
    if (action) {
      sessionRef = Array.from(cards.targets.values()).find(t =>
        t.session.id === action.id && t.session.type === action.type)?.root
      if (!sessionRef || !cards.snapshot.families.some(f => f.root === sessionRef)) throw new Error('denied')
    }
    return { identity, proof, evidence: referenceEvidence(), records, snapshot, cards, sessionRef }
  }

  async function invoke(method: string, input: unknown) {
    if (method === 'connect' && !connecting) {
      connecting = true
      const identity = await connector.connect().finally(() => { connecting = false })
      check()
      state = begin(identity)
      home?.connect({ source, approvalRevision }, { workspaceId: identity.workspaceId, userId: identity.userId }, !!action)
      lastCheck = Date.now()
      const prior = navigation.get(source)
      const returnKey = prior?.approvalRevision === approvalRevision ? prior.key : undefined
      navigation.delete(source)
      return { identity, sessions: state.cards.snapshot, sessionRef: state.sessionRef, returnKey,
        ...state.records.current(), capabilities: home?.adapter ? ['home.sessionReferences'] : [] }
    }
    if (!state) throw new Error('denied')
    const activation = state
    const { records, proof, evidence, identity, sessionRef } = activation
    const scope = { workspaceId:identity.workspaceId, userId:identity.userId }
    if (method === 'read') {
      const sequence = ++readSequence
      const answer = await connector.read(input)
      check()
      if (activation !== state) throw new Error('missing')
      const observations = home?.adapter?.fromRead
        ? home.adapter.fromRead(answer, identity)
        : proof.remember(answer, sequence)
      if (home?.adapter) evidence.remember(observations, sequence)
      lastCheck = Date.now()
      return answer
    }
    if (method === 'close' && action) return notify({source,approvalRevision,kind:'close'})
    if (method === 'snapshot' && Date.now() - lastCheck < 60_000) {
      state.cards = state.snapshot()
      return state.cards.snapshot
    }
    // Label refreshes race each other, but must never cancel a save. Saves have their own record revision.
    const publication = method === 'labels' ? ++publicationSequence : undefined
    const offered = state.cards
    await connector.verify()
    check()
    if (activation !== state || (publication !== undefined && publication !== publicationSequence)) throw new Error('missing')
    lastCheck = Date.now()
    if (method === 'snapshot') {
      state.cards = state.snapshot()
      return state.cards.snapshot
    }
    if (method === 'open' || method === 'save' || method === 'labels') state.cards = state.snapshot()
    const { targets, snapshot } = state.cards
    const publish = (requested?: unknown[]) => {
      const labels: HomeDestination[] = []
      const sessions = new Map<string, SessionRef>()
      if (requested) {
        const allowed = new Set(snapshot.families.map(f => f.root))
        const offeredRoots = new Set(offered.snapshot.families.map(f => f.root))
        for (const label of requested) {
          if (!isRecord(label) || typeof label.ref !== 'string') throw new Error('denied')
          const target = targets.get(label.ref)
          const prior = offered.targets.get(label.ref)
          if (!target || !prior || target.session.id !== prior.session.id || target.session.type !== prior.session.type ||
              !offeredRoots.has(label.ref) || !allowed.has(label.ref) || (sessionRef && sessionRef !== label.ref)) throw new Error('missing')
          sessions.set(target.cardKey, target.session)
          labels.push(evidence.label(label, target.cardKey))
        }
      } else {
        // Older clients send issue IDs as a refresh signal. Their links always come from committed records.
        const { entries } = records.current().book
        for (const { root } of snapshot.families) {
          if (sessionRef && sessionRef !== root) continue
          const target = targets.get(root)
          const entry = entries[root]
          if (!entry || !target) continue
          const issue = entry.primary && proof.issues.get(entry.primary)
          const project = entry.directProjectId && proof.projects.get(entry.directProjectId)
          if (issue) {
            sessions.set(target.cardKey, target.session)
            const { id, key, url, status } = issue
            const reference = url && home?.adapter ? evidence.verify({ id, key, url, status, collapseLeadingKey: true }) : undefined
            labels.push({ cardKey: target.cardKey, issue, reference })
          } else if (project) labels.push({ cardKey:target.cardKey, project:{id:project.id,name:project.name} })
        }
      }
      const partial = sessionRef ? targets.get(sessionRef)?.cardKey : undefined
      if (sessionRef && !partial) throw new Error('missing')
      home?.publish(labels, sessions, partial)
      notify({source,approvalRevision,kind:'labels',scope,workspaceSlug:identity.workspaceSlug,labels,partial})
    }
    if (!isRecord(input)) throw new Error('denied')
    switch (method) {
      case 'save': {
        const allowed = new Set(snapshot.families.map(f => f.root))
        const origins = new Map(snapshot.families.flatMap(f => f.origin ? [[f.root, f.origin] as const] : []))
        const saved = records.save(input, allowed, origins)
        publish()
        return saved
      }
      case 'open': {
        const target = typeof input.ref === 'string' && targets.get(input.ref)
        const family = target && snapshot.families.find(f => f.root === target.root)
        if (!target || !family) throw new Error('missing')
        if (typeof input.returnKey === 'string' && input.returnKey.length <= 256) {
          navigation.set(source, { approvalRevision, key: input.returnKey })
        }
        const selected = target.cardKey === targets.get(family.root)?.cardKey ? targets.get(family.openTarget) : target
        if (!selected) throw new Error('missing')
        return notify({ source,approvalRevision,kind:'open',session:selected.session,retained:family.members.map(m => targets.get(m.ref)!.cardKey) })
      }
      case 'compose':
        return notify({source,approvalRevision,kind:'compose',scope,...proof.destination(input)})
      case 'external': {
        const url = input.url
        if (typeof url !== 'string' || ![...proof.issues.values()].some(issue => issue.url === url)) throw new Error('missing')
        return shell.openExternal(url)
      }
      case 'labels': {
        if (!Array.isArray(input.labels) || input.labels.length > targets.size * 8) throw new Error('denied')
        if (input.format === 'session' || input.labels.some(label => isRecord(label) && 'text' in label)) {
          return publish(input.labels)
        }
        for (const label of input.labels) {
          if (!isRecord(label) || typeof label.ref !== 'string' || !isUuid(label.issueId) ||
              Object.keys(label).length !== 2) throw new Error('denied')
        }
        return publish()
      }
      default: throw new Error('denied')
    }
  }

  return {
    checkApproval,
    check,
    dispose: () => controller.abort(),
    async call(method: string, input: unknown) {
      busy++
      try {
        check()
        if (busy > 16) throw new Error('transient')
        const answer = await invoke(method,input)
        check()
        return answer
      } catch (err) {
        const reason = err instanceof Error ? err.message : ''
        if (reason === 'denied' || reason === 'unavailable') {
          if (!signal.aborted) {
            home?.revoke()
            notify({source,approvalRevision,kind:'revoked'})
          }
          controller.abort()
          throw new Error('denied')
        }
        throw new Error(['missing','conflict'].includes(reason) ? reason : 'transient')
      } finally { busy-- }
    },
  }
}
