import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { isRecord, isUuid } from '../../shared/guards'
import {
  managedEffort, managedModelError, managedTiming, MANAGED_ACTIONS, type ManagedConfig, type ManagedConversation,
  type ManagedDraft, type ManagedModel, type ManagedRequest,
} from '../../shared/managedRuns'
import { parsePortableDefinition, type AgentDraft, type Revision } from '../../shared/portableAgents'
import { isCliProvider } from '../../shared/types'
import { tooBroad } from '../approvals/protocol'
import { projectFolder, type ManagedRuns } from '../managedRuns'
import type { PortableAgents } from '../portableAgents'
import { belowWorktree, isProtectedFolder } from '../protectedPaths'
import { transaction } from '../store/db'
import { getRun } from '../store/runs'
import { waitBudgetMs } from './launch'

type Project = ReturnType<typeof projectFolder>
type Pending = {
  view: ManagedRequest
  project: Project
  token: string | null
  replaceToken?: string
  finishedAttempt?: string
  resolve(result: string): void
  cleanup(): void
  expiresAt: number
}
type Tool = 'list' | 'read' | 'verify' | 'request'

const REF = ['id', 'revision', 'bindingVersion']
const REQUEST_LIFETIME_MS = 30 * 60_000
const asManaged = (draft: AgentDraft): ManagedDraft | null =>
  draft.definition.schemaVersion === 2 && !draft.imported
    ? { id: draft.id, revision: draft.revision, definition: draft.definition } : null

function only(args: Record<string, unknown>, keys: readonly string[]) {
  if (Object.keys(args).some((key) => !keys.includes(key))) throw new Error('Unexpected managed agent argument.')
}

/** The session tool can only stage a proposal. Only the native composer has access to answer(). */
export class ManagedAgentConversation {
  private readonly pending = new Map<string, Pending>()

  constructor(
    private readonly db: DatabaseSync,
    private readonly agents: PortableAgents,
    private readonly managed: ManagedRuns,
    private readonly home: string,
    private readonly changed: (runId: string) => void,
  ) {}

  private caller(runId: string) {
    const run = getRun(this.db, runId)
    if (!run || run.origin !== 'orbit' || !isCliProvider(run.provider) || !run.nativeRef)
      throw new Error('Open a started Orbit session to manage agents.')
    return { folder: run.folder, provider: run.provider }
  }

  private project(folder: string): Project | null {
    try {
      const project = projectFolder(folder)
      if (!tooBroad(project.folder, realpathSync(this.home)) &&
          !isProtectedFolder(belowWorktree(project.folder.split(sep).filter(Boolean)))) return project
    } catch {
      // A missing or unreadable project has no MCP scope.
    }
    return null
  }

  private scoped(record: AgentDraft, runId: string, project: Project | null) {
    const draft = asManaged(record)
    if (!draft) return
    try {
      const binding = this.managed.bindingSummary(draft)
      const visible = binding
        ? binding.folder === project?.folder && binding.folderId === project.folderId
        : record.sourceRunId === runId
      if (visible)
        return { draft, updatedAt: record.updatedAt, schedule: binding?.schedule ?? null }
    } catch {
      // An unreadable binding cannot establish project scope.
    }
  }

  private list(runId: string, project: Project | null) {
    const names = new Map<string, number>()
    const entries = this.agents.list().drafts.flatMap(record => {
      const entry = this.scoped(record, runId, project)
      if (!entry) return []
      const key = entry.draft.definition.name.trim().toLowerCase()
      names.set(key, (names.get(key) ?? 0) + 1)
      return [{ ...entry, key }]
    })
    return entries.map(({ draft: { id, revision, definition }, key, updatedAt, schedule }) => ({
      id, revision, name: definition.name,
      ...(names.get(key)! > 1 && { updatedAt, preview: definition.instructions.slice(0, 160), schedule }),
    }))
  }

  private removeProposal(runId: string, requestId: string, outcome: 'accepted' | 'dismissed' | 'cancelled' | 'expired' = 'expired') {
    const request = this.pending.get(runId)
    if (!request || request.view.id !== requestId) return
    request.cleanup()
    if (outcome !== 'accepted') request.resolve('Request ' + outcome + '. No changes applied.')
    this.pending.delete(runId)
    this.changed(runId)
  }

  archive(ref: Revision) {
    this.managed.archive(ref)
    for (const [runId, { view }] of this.pending) {
      if (view.draft.id === ref.id || view.replace?.draft.id === ref.id) this.removeProposal(runId, view.id)
    }
  }

  private proposal(runId: string) {
    const request = this.pending.get(runId)
    if (request && request.expiresAt <= Date.now()) {
      this.removeProposal(runId, request.view.id)
      return undefined
    }
    return request
  }

  conversation(runId: string): ManagedConversation {
    const run = getRun(this.db, runId)
    if (!run || run.origin !== 'orbit' || !isCliProvider(run.provider)) return { drafts: [], request: null }
    const project = this.project(run.folder)
    return {
      drafts: this.agents.list().drafts.flatMap(record => {
        const draft = record.sourceRunId === runId ? asManaged(record) : this.scoped(record, runId, project)?.draft
        return draft ? [draft] : []
      }),
      request: this.proposal(runId)?.view ?? null,
    }
  }

  conversationState(runId: string, draft: Revision) {
    const run = getRun(this.db, runId)
    let project: Project | null = null
    if (run?.origin === 'orbit' && isCliProvider(run.provider)) {
      try {
        project = projectFolder(run.folder)
      } catch {
        // Native discovery still shows its source drafts; unavailable folders have no attempt history.
      }
    }
    return this.managed.state(draft, project)
  }

  private scopedDraft(runId: string, project: Project | null, args: Record<string, unknown>) {
    if (!isUuid(args.id) || typeof args.revision !== 'number' || !Number.isSafeInteger(args.revision) || args.revision < 1)
      throw new Error('List managed agents and use a current agent ID and revision.')
    const outsideScope = 'This managed agent is unavailable in the session’s scope.'
    let record: AgentDraft
    try {
      record = this.agents.get(args.id)
    } catch {
      throw new Error(outsideScope)
    }
    const draft = this.scoped(record, runId, project)?.draft
    if (!draft) throw new Error(outsideScope)
    if (draft.revision !== args.revision) throw new Error('This agent changed. List managed agents again.')
    return draft
  }

  call(runId: string, tool: Exclude<Tool, 'request'>, args: Record<string, unknown>): string
  call(runId: string, tool: Tool, args: Record<string, unknown>, signal?: AbortSignal): string | Promise<string>
  call(runId: string, tool: Tool, args: Record<string, unknown>, signal?: AbortSignal) {
    const run = this.caller(runId)
    const project = this.project(run.folder)
    if (tool === 'list') {
      only(args, [])
      return JSON.stringify(this.list(runId, project))
    }
    if (tool !== 'request') only(args, ['id', 'revision'])
    const draft = this.scopedDraft(runId, project, args)
    const { models, binding, ...state } = this.managed.state(draft, project)
    const bindingVersion = binding?.token ?? null
    if (tool !== 'request') {
      const { token: _token, ...settings } = binding ?? {}
      return JSON.stringify({
        id: draft.id, revision: draft.revision, name: draft.definition.name, bindingVersion,
        binding: binding ? settings : null, ...state,
        ...(tool === 'read' && { instructions: draft.definition.instructions, models }),
      })
    }

    if (!project) throw new Error('Choose an accessible project in Orbit.')
    if (args.bindingVersion !== bindingVersion) throw new Error('Run settings changed. Read the managed agent again.')
    const action = MANAGED_ACTIONS.find((value) => value === args.action)
    if (!action) throw new Error('Choose a managed agent action.')
    if (this.proposal(runId)) throw new Error('This session already has a request. Review or dismiss it in Orbit.')
    const fields = [...REF, 'action']
    const view: ManagedRequest = { id: randomUUID(), action, draft, config: binding, timeZone: state.timeZone }
    let finishedAttempt: string | undefined
    if (action === 'revise' || action === 'rename') {
      const key = action === 'revise' ? 'instructions' : 'name'
      only(args, [...fields, key])
      const definition = parsePortableDefinition({ ...draft.definition, [key]: args[key] })
      if (definition.schemaVersion !== 2 || definition[key] === draft.definition[key]) throw new Error('Propose a change.')
      view.proposed = { id: draft.id, revision: draft.revision + 1, definition }
      view.enable = binding?.enabled
    } else if (action === 'configure') {
      only(args, [...fields, 'provider', 'model', 'effort', 'time', 'cadence', 'days', 'enable', 'replace'])
      if (args.enable !== undefined && typeof args.enable !== 'boolean') throw new Error('Choose whether to enable the schedule.')
      view.config = this.requestConfig(args, project, binding, models)
      view.enable = args.enable === true
      if (view.enable && !view.config.time) throw new Error('Set a schedule time before enabling the schedule.')
    } else {
      only(args, action === 'enable' ? [...fields, 'replace'] : fields)
      if (!binding && action !== 'archive') throw new Error('Configure this agent in Orbit first.')
      if (action === 'enable' && (!binding?.approved || !binding.time))
        throw new Error('Approve a revision with a schedule time first.')
      if (action === 'pause' && !binding?.enabled) throw new Error('The schedule is already paused.')
      if (action === 'run_now' && !state.canRun) throw new Error('The agent is not ready to run. Verify its state.')
      if (action === 'detach') {
        if (!binding?.approved) throw new Error('Approve this revision before detaching.')
        finishedAttempt = this.managed.detachableAttempt(draft.id)
      }
    }
    let replaceToken: string | undefined
    if (args.replace !== undefined) {
      if (!isRecord(args.replace) || (action !== 'enable' && !view.enable))
        throw new Error('Replacement requires enabling a schedule.')
      only(args.replace, REF)
      const old = this.scopedDraft(runId, project, args.replace)
      const previous = this.managed.state(old, project).binding
      if (old.id === draft.id || !previous?.enabled || previous.token !== args.replace.bindingVersion)
        throw new Error('Read a different active schedule to replace.')
      view.replace = { draft: old, config: previous }
      replaceToken = previous.token
    }

    signal?.throwIfAborted()
    const lifetime = Math.min(REQUEST_LIFETIME_MS, waitBudgetMs(run.provider))
    return new Promise<string>((resolve) => {
      const cancel = () => this.removeProposal(runId, view.id, 'cancelled')
      const timer = setTimeout(() => this.removeProposal(runId, view.id), lifetime).unref()
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
      }
      this.pending.set(runId, { view, project, token: bindingVersion, replaceToken, finishedAttempt,
        expiresAt: Date.now() + lifetime, resolve, cleanup })
      signal?.addEventListener('abort', cancel, { once: true })
      this.changed(runId)
    })
  }

  private requestConfig(
    args: Record<string, unknown>, project: Project, binding: ManagedConfig | null,
    models: readonly ManagedModel[],
  ): ManagedConfig {
    const model = models.find((m) => m.provider === args.provider && m.id === args.model)
    if (!model) throw new Error('Choose an available provider and model.')
    // An older caller can edit timing alone. Explicit null requests the provider default.
    const savedEffort = binding?.provider === model.provider && binding.model === model.id ? binding.effort : undefined
    const effort = args.effort === undefined ? savedEffort : managedEffort(args.effort)
    const error = managedModelError(model, effort)
    if (error) throw new Error(error)
    return { folder: project.folder, provider: model.provider, model: model.id, effort, ...managedTiming(args) }
  }

  async answer(runId: string, requestId: string, accept: boolean) {
    const request = this.proposal(runId)
    if (!request || request.view.id !== requestId) {
      this.changed(runId)
      throw new Error('This request expired or was already answered.')
    }
    this.removeProposal(runId, requestId, accept ? 'accepted' : 'dismissed')
    if (!accept) return
    try {
      await this.apply(runId, request)
      request.resolve('Request accepted and applied.' + (request.view.proposed ? ' Saved revision ' + request.view.proposed.revision + '.' : ''))
    } catch (error) {
      request.resolve('Request accepted but failed. Read the current state before retrying.')
      throw error
    }
  }

  private async apply(runId: string, request: Pending) {
    const project = this.project(this.caller(runId).folder)
    const { draft, action, config, timeZone, proposed, enable, replace } = request.view
    if (!project || project.folder !== request.project.folder || project.folderId !== request.project.folderId)
      throw new Error('The project or agent changed. Request the action again.')
    const check = (expected: ManagedDraft, token: string | null) => {
      const record = this.agents.current(expected)
      if (!this.scoped(record, runId, project) || JSON.stringify(record.definition) !== JSON.stringify(expected.definition)) throw new Error('The project or agent changed. Request the action again.')
      const state = this.managed.state(expected)
      if (state.timeZone !== timeZone || (state.binding?.token ?? null) !== token)
        throw new Error('The timezone or run settings changed. Request the action again.')
    }
    check(draft, request.token)
    if (proposed) this.managed.revise(draft, proposed.definition)
    else if (action === 'archive') this.archive(draft)
    else if (action === 'detach') this.managed.resetSession(draft, request.token, request.finishedAttempt)
    else if (action === 'run_now') await this.managed.runNow(draft, request.token)
    else transaction(this.db, () => {
      if (replace) {
        check(replace.draft, request.replaceToken!)
        this.managed.schedule(replace.draft, request.replaceToken, false)
      }
      if (action === 'configure' || action === 'approve') this.managed.configure(draft, request.token, config, project, enable)
      else this.managed.schedule(draft, request.token, action === 'enable')
    })
  }
}
