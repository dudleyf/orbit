import type { DatabaseSync } from 'node:sqlite'
import { shell } from 'electron'
import { isRecord, isUuid } from '../../shared/guards'
import type { HomeDestination, ProjectNotice } from '../../shared/plugins/projects'
import type { SessionRef } from '../../shared/thread'
import type { OutsideRow } from '../../shared/types'
import { projectCards, type Identity } from './cards'
import { createConnector } from './connector'
import { projectEvidence } from './evidence'
import { projectRecords } from './records'
import { requireApproval } from './repositoryTrust'

export type ProjectHost = {
  db: DatabaseSync
  rows(): OutsideRow[]
  binary(): Promise<string | null>
  connector?: typeof createConnector
}

export type ProjectNavigation = Map<string, { approvalRevision: string; key: string }>

export function projectActivation(host: ProjectHost, source: string, action: SessionRef | null,
  notify: (notice: ProjectNotice) => void, navigation: ProjectNavigation) {
  const { db } = host
  const approvalRevision = requireApproval(db, source)
  const controller = new AbortController()
  const { signal } = controller
  const connector = (host.connector ?? createConnector)(host.binary, signal, check)
  let previousLabels = ''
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
    return { identity, proof, records, snapshot, cards, sessionRef }
  }

  async function invoke(method: string, input: unknown) {
    if (method === 'connect' && !connecting) {
      connecting = true
      const identity = await connector.connect().finally(() => { connecting = false })
      check()
      state = begin(identity)
      lastCheck = Date.now()
      const prior = navigation.get(source)
      const returnKey = prior?.approvalRevision === approvalRevision ? prior.key : undefined
      navigation.delete(source)
      return { identity, sessions: state.cards.snapshot, sessionRef: state.sessionRef, returnKey,
        ...state.records.current(), capabilities: ['home.sessionReferences'] }
    }
    if (!state) throw new Error('denied')
    const { records, proof, identity, sessionRef } = state
    const scope = { workspaceId:identity.workspaceId, userId:identity.userId }
    if (method === 'read') {
      const answer = await connector.read(input)
      check()
      proof.remember(answer)
      lastCheck = Date.now()
      return answer
    }
    if (method === 'close' && action) return notify({source,approvalRevision,kind:'close'})
    if (method === 'snapshot' && Date.now() - lastCheck < 60_000) {
      state.cards = state.snapshot()
      return state.cards.snapshot
    }
    await connector.verify()
    check()
    lastCheck = Date.now()
    if (method === 'snapshot') {
      state.cards = state.snapshot()
      return state.cards.snapshot
    }
    if (method === 'open' || method === 'save' || method === 'labels') state.cards = state.snapshot()
    const { targets, snapshot } = state.cards
    const publish = () => {
      // Resolve both types from committed account choices and current, verified reads.
      // A guest cannot supply display text or bind a chip to an unrelated card.
      const { entries } = records.current().book
      const labels: HomeDestination[] = []
      for (const { root } of snapshot.families) {
        if (sessionRef && sessionRef !== root) continue
        const target = targets.get(root)
        const entry = entries[root]
        if (!entry || !target) continue
        const issue = entry.primary && proof.issues.get(entry.primary)
        const project = entry.directProjectId && proof.projects.get(entry.directProjectId)
        if (issue) labels.push({ cardKey:target.cardKey, issue })
        else if (project) labels.push({ cardKey:target.cardKey, project:{id:project.id,name:project.name} })
      }
      const partial = sessionRef ? targets.get(sessionRef)?.cardKey : undefined
      if (sessionRef && !partial) throw new Error('missing')
      const digest = JSON.stringify([scope, labels, partial])
      if (previousLabels === digest) return
      previousLabels = digest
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
        if (!Array.isArray(input.labels) || input.labels.length > targets.size) throw new Error('denied')
        for (const label of input.labels) {
          if (!isRecord(label) || typeof label.ref !== 'string' || !isUuid(label.issueId)) throw new Error('denied')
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
          if (!signal.aborted) notify({source,approvalRevision,kind:'revoked'})
          controller.abort()
          throw new Error('denied')
        }
        throw new Error(['missing','conflict'].includes(reason) ? reason : 'transient')
      } finally { busy-- }
    },
  }
}
