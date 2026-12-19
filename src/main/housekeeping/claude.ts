import { execFile, spawn as spawnChild } from 'node:child_process'
import { lstat, readdir, readFile, rmdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isRecord, isUuid } from '../../shared/guards'
import { isTicketId, type TicketState } from '../../shared/tickets'
import { claudeSettingsPath } from '../hooks/claudeSettings'
import { parseJsonObject } from '../jsonl'
import { claudeChildEnv, resolveClaudeBin } from '../providers/claude/binary'
import { claudeProjectsDir } from '../providers/claude/history'
import { claudeServerName } from '../providers/claude/stream'
import { type ChildLike, collectStderr, retryingLookup, withStderr } from '../providers/common'
import { baseName, isIssueUrl, isToolResultError, issueRecords, issueStatus, issueUuid } from '../tickets/parse'
import { connectorPermissions, LINEAR, TICKET_READS, usesConnectors } from './connectors'
import { TASKS, parseOutput } from './prompts'
import {
  HOUSEKEEPING_MODELS,
  HOUSEKEEPING_TIMEOUT_MS,
  type Housekeeper,
  type HousekeepingResult,
  type HousekeepingTask,
  LiveCalls,
  runCall,
  SCRATCH_PREFIX,
  type TicketsOutput,
  scratchFolder,
} from './types'

export const DISALLOWED_TOOLS = ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']
/** No hooks from any settings source (Chad's user hooks include a stop notifier). */
export const ISOLATED_SETTINGS = JSON.stringify({ disableAllHooks: true })

/**
 * Every server `claude mcp list` shows, whatever its status (connected, needs auth, failed, pending), named as it
 * appears in tool names (`claude.ai Slack` -> `claude_ai_Slack`). Servers outside the allowed families are denied
 * whole even when not connected now, since one can connect mid-session.
 */
export function parseMcpList(text: string): string[] {
  const names: string[] = []
  for (const line of text.split('\n')) {
    const m = /^(.+?): .* - (✔|!|✘|⏸)/.exec(line)
    if (m) names.push(claudeServerName(m[1]!))
  }
  return [...new Set(names)]
}

/** `claude mcp list` from an empty folder, so no project .mcp.json joins the list; the folder's project goes with it. */
function listConnectedServers(bin: string): Promise<string[]> {
  const folder = scratchFolder()
  return new Promise<string[]>((resolve, reject) => {
    execFile(bin, ['mcp', 'list'], { cwd: folder.path, encoding: 'utf8', timeout: 30_000, env: claudeChildEnv() }, (err, out) => {
      if (err) return reject(new Error(`housekeeping tickets: claude mcp list failed: ${err.message}`))
      resolve(parseMcpList(out))
    })
  }).finally(() => {
    folder.remove()
    void removeScratchProject(folder.path)
  })
}

/** Whether `path` holds nothing but folders (empty ones, or ones holding only folders). */
async function onlyFolders(path: string): Promise<boolean> {
  const entries = await readdir(path, { withFileTypes: true, recursive: true })
  return entries.every((e) => e.isDirectory())
}

/** Whether `path` is a real folder, not a symlink to one (lstat, which never follows the link). */
async function realFolder(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null))?.isDirectory() ?? false
}

/**
 * Removes `path` and the folders under it, deepest first, each only while empty (a plain rmdir, never a recursive
 * delete): a file there, even one a CLI writes meanwhile, keeps its folder and every folder above it. A symlink is never
 * followed, at `path` or below it: it is not a folder here, so it keeps its folder too. Answers whether `path` went;
 * never rejects.
 */
export async function removeFolderTree(path: string): Promise<boolean> {
  try {
    if (!(await realFolder(path))) return false
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isDirectory()) await removeFolderTree(join(path, entry.name))
    }
    await rmdir(path)
    return true
  } catch {
    // holds a file, gone meanwhile, or not ours to remove
    return false
  }
}

/**
 * Removes each folder in `projectsDir` whose name `matches` and that holds nothing but folders; returns how many. An
 * entry that is a symlink is no folder of Claude's, so the folders it points at (outside `projectsDir`) are never read
 * or removed.
 */
async function removeEmptyProjects(projectsDir: string, matches: (name: string) => boolean): Promise<number> {
  let removed = 0
  const dirs = await readdir(projectsDir).catch(() => [] as string[])
  for (const dir of dirs) {
    if (!matches(dir)) continue
    const path = join(projectsDir, dir)
    if (!(await realFolder(path))) continue
    // Checked first, so a folder holding a file is left whole; the removal itself still never deletes a file.
    if ((await onlyFolders(path).catch(() => false)) && (await removeFolderTree(path))) removed++
  }
  return removed
}

/**
 * Removes the project folder Claude made for `scratch`, when it holds nothing but empty folders: the CLI makes one
 * (with an empty memory folder) for every folder it starts in, even with no session persisted. The folder is found by
 * the scratch folder's random name, which the CLI's path encoding keeps as it is (letters, digits and dashes), so that
 * encoding is not re-derived here. Best effort: a folder that cannot be read or removed is left alone.
 */
export async function removeScratchProject(scratch: string, projectsDir = claudeProjectsDir()): Promise<void> {
  const suffix = `-${basename(scratch)}`
  await removeEmptyProjects(projectsDir, (dir) => dir.endsWith(suffix))
}

/**
 * Removes every empty project folder Claude made for one of Orbit's scratch folders (launches before
 * removeScratchProject existed left hundreds); a folder holding any file is kept. Returns how many went.
 */
export function removeEmptyScratchProjects(projectsDir = claudeProjectsDir()): Promise<number> {
  return removeEmptyProjects(projectsDir, (dir) => dir.includes(`-${SCRATCH_PREFIX}`))
}

/**
 * The `mcp__` entries in the user's permissions.allow (read only, never written), in the settings file the CLI loads
 * (claudeSettingsPath, which honors $CLAUDE_CONFIG_DIR). Lookups load user settings, so such a rule would pre-approve
 * that MCP tool there; the deny list still covers write verbs and other servers, but Orbit warns at startup so a new
 * rule is noticed. [] when the file is missing or unreadable.
 */
export async function userMcpAllowRules(file = claudeSettingsPath()): Promise<string[]> {
  try {
    const allow = (JSON.parse(await readFile(file, 'utf8')) as { permissions?: { allow?: unknown } }).permissions?.allow
    return Array.isArray(allow) ? allow.filter((r): r is string => typeof r === 'string' && r.startsWith('mcp__')) : []
  } catch {
    return []
  }
}

export interface ClaudeHousekeeperDeps {
  bin?: () => Promise<string>
  spawn?: (bin: string, args: string[], opts: { cwd: string }) => ChildLike
  /** Listed MCP server names in tool-name form, any status; defaults to `claude mcp list`. */
  listServers?: (bin: string) => Promise<string[]>
  timeoutMs?: number
  /** Claude's projects folder, where each call's scratch folder gets a project folder; claudeProjectsDir by default. */
  projectsDir?: string
}

/**
 * The full argument list for one call. Every call: dontAsk with no prompts (a user default of `auto` would
 * otherwise approve writes), no hooks, file and shell tools disallowed. Every other task loads no settings, no MCP
 * servers and no tools. The connector task (the ticket refresh) loads user settings only
 * (claude.ai connectors need them), keeps only ToolSearch among built-ins (with none, every connector schema loads
 * at once and overflows the context), allows the curated read tools its scope permits on the allowed connector
 * servers, and denies their write verbs, the read tools outside its scope, and every other server.
 */
export function claudeArgs(task: HousekeepingTask, servers: string[]): string[] {
  // The ticket refresh reads the event stream: its tool calls are the evidence that Linear answered.
  const output = task === 'tickets' ? ['stream-json', '--verbose'] : ['json']
  const args = ['-p', '--output-format', ...output, '--model', HOUSEKEEPING_MODELS.claude, '--no-session-persistence']
  args.push('--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--settings', ISOLATED_SETTINGS)
  args.push('--json-schema', JSON.stringify(TASKS[task].schema))
  const denied = [...DISALLOWED_TOOLS]
  if (usesConnectors(task)) {
    const perms = connectorPermissions(servers)
    args.push('--setting-sources', 'user', '--tools', 'ToolSearch')
    if (perms.allowed.length) args.push('--allowedTools', ...perms.allowed)
    denied.push(...perms.denied)
  } else {
    args.push('--setting-sources', '', '--strict-mcp-config', '--tools', '')
  }
  // Variadic: keep it last, and send the prompt on stdin, so nothing after it is read as a tool name.
  args.push('--disallowedTools', ...denied)
  return args
}

/** One `claude -p` call per task on Haiku, in a fresh empty folder. */
export class ClaudeHousekeeper implements Housekeeper {
  private servers: Promise<string[]> | null = null
  /** The claude binary, looked up once, and again after a failed lookup or call. */
  private bin = retryingLookup(() => (this.deps.bin ?? resolveClaudeBin)())
  private calls = new LiveCalls()

  constructor(private deps: ClaudeHousekeeperDeps = {}) {}

  async run<T>(task: HousekeepingTask, input: string, atSend?: () => string): Promise<HousekeepingResult<T>> {
    const started = Date.now()
    let bin = ''
    let args: string[] = []
    let servers: string[] = []
    // The timeout covers the server listing too; a listing that ends after it spawns nothing.
    const value = await runCall(this.calls, task, this.deps.timeoutMs ?? HOUSEKEEPING_TIMEOUT_MS, {
      prepare: async () => {
        bin = await this.bin.get()
        servers = usesConnectors(task) ? await this.connectorServers(bin) : []
        args = claudeArgs(task, servers)
      },
      spawn: (cwd) => (this.deps.spawn ?? defaultSpawn)(bin, args, { cwd }),
      parse: (child) => collect(task, child, atSend?.() ?? input, servers),
      cleanup: (cwd) => removeScratchProject(cwd, this.deps.projectsDir),
    }).catch((err: unknown) => {
      this.bin.reset()
      throw err
    })
    return { value: value as T, model: HOUSEKEEPING_MODELS.claude, backend: 'claude', ms: Date.now() - started }
  }

  dispose(): void {
    this.calls.dispose()
  }

  private connectorServers(bin: string): Promise<string[]> {
    if (!this.servers) {
      this.servers = (this.deps.listServers ?? listConnectedServers)(bin)
      // A failed listing is retried on the next lookup rather than cached.
      this.servers.catch(() => (this.servers = null))
    }
    return this.servers
  }
}

/** Writes the prompt, waits for exit, and returns the task output parsed from the CLI's result. */
function collect(task: HousekeepingTask, child: ChildLike, input: string, servers: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let out = ''
    const stderr = collectStderr(child.stderr)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c: string) => (out += c))
    child.on('error', (err) => reject(new Error(`housekeeping ${task}: claude failed to start: ${err.message}`)))
    child.on('close', (code, signal) => {
      try {
        // An error result (rate limit, auth) can come with a non-zero exit; its message beats the exit code.
        if (code !== 0 && !out.trim()) {
          throw new Error(withStderr(`housekeeping ${task}: claude exited with ${signal ? `signal ${signal}` : `code ${code}`}`, stderr))
        }
        resolve(parseResult(task, out, input, servers))
      } catch (err) {
        reject(err)
      }
    })
    child.stdin.on('error', () => {}) // a child that died early surfaces through 'close'
    child.stdin.end(TASKS[task].prompt(input))
  })
}

interface CliResult {
  is_error?: boolean
  result?: unknown
  structured_output?: unknown
}

/** JSON text that is a plain object (not an array), or null. */
function jsonRecord(text: string): Record<string, unknown> | null {
  const value = parseJsonObject<unknown>(text)
  return isRecord(value) ? value : null
}

function parseResult(task: HousekeepingTask, out: string, input: string, servers: string[]): unknown {
  const stream = task === 'tickets' ? readTicketStream(out, servers) : null
  const r = stream ? stream.result : (jsonRecord(out) as CliResult | null)
  if (!r) throw new Error(`housekeeping ${task}: claude printed no JSON result: ${out.slice(0, 200)}`)
  if (r.is_error) throw new Error(`housekeeping ${task}: claude failed: ${String(r.result ?? 'unknown error')}`)
  if (!stream) return parseOutput(task, r.structured_output ?? r.result)
  // Without a Linear read that returned, the states the model gives are not Linear's and are not applied.
  if (!stream.linearRead) throw new Error('housekeeping tickets: no Linear lookup ran (no get_issue or list_issues call returned)')
  const output = parseOutput(task, r.structured_output ?? r.result) as TicketsOutput
  return { tickets: verifiedStates(input, output.tickets, stream.issues) }
}

interface ReadIssue extends TicketState {
  prior: string[]
}

/** Only structured issue fields can establish identity. A model may fill a missing state field if the read agrees. */
function verifiedStates(input: string, states: TicketState[], issues: ReadIssue[]): TicketState[] {
  const verified: TicketState[] = []
  for (const line of input.split('\n')) {
    const [key, uid] = line.trim().split(/\s+/)
    if (!isTicketId(key)) continue
    const uuid = isUuid(uid) ? uid.toLowerCase() : undefined
    const ids = new Set(issues.filter((issue) =>
      issue.id === key || (!!uuid && issue.uuid === uuid) || issue.prior.includes(key),
    ).map((issue) => issue.id))
    if (ids.size !== 1) continue
    const [id] = ids
    const records = issues.filter((issue) => issue.id === id)
    const uuids = new Set(records.map((issue) => issue.uuid).filter(Boolean))
    if (uuids.size > 1 || (uuid && uuids.size && !uuids.has(uuid))) continue
    const names = new Set(records.map((issue) => issue.status).filter((name) => name !== null))
    const types = new Set(records.map((issue) => issue.statusType).filter((type) => type !== null))
    if (names.size > 1 || types.size > 1) continue
    const [name] = names
    const [type] = types
    const summaries = name || type
      ? states.filter((state) => state.id === id && (!name || state.status === name) && (!type || state.statusType === type))
      : []
    const summary = summaries.length === 1 ? summaries[0] : undefined
    const [readUuid] = uuids
    const urls = new Set(records.map((issue) => issue.url).filter(Boolean))
    verified.push({
      id, status: name ?? summary?.status ?? null, statusType: type ?? summary?.statusType ?? null,
      ...(id !== key ? { previousId: key } : {}),
      ...(readUuid ? { uuid: readUuid } : {}),
      ...(urls.size === 1 ? { url: [...urls][0] } : {}),
    })
  }
  return verified
}

/**
 * Reads `claude -p --output-format stream-json --verbose` output: the final `result` line (it carries
 * `structured_output` and `is_error` as the json output does), whether an assistant `tool_use` of a Linear read was
 * answered by a `tool_result` that is not an error, and the issue records those answers returned. A ToolSearch
 * call alone, a denied call or a failed one is no lookup. Shapes recorded from the CLI on 2026-12-02 (a denied call's
 * tool_result has `is_error: true`).
 */
function readTicketStream(out: string, servers: string[]): { result: CliResult | null; linearRead: boolean; issues: ReadIssue[] } {
  const linearServers = new Set(servers.filter((server) => LINEAR.server.test(server)).map((server) => `mcp__${server}`))
  const reads = new Set<string>()
  const issues: ReadIssue[] = []
  let result: CliResult | null = null
  let linearRead = false
  for (const line of out.split('\n')) {
    const msg = jsonRecord(line)
    if (!msg) continue
    if (msg.type === 'result') {
      result = msg as CliResult
      continue
    }
    const content = isRecord(msg.message) ? msg.message.content : null
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (!isRecord(block)) continue
      if (msg.type === 'assistant' && block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        const server = block.name.slice(0, block.name.lastIndexOf('__'))
        const tool = baseName(block.name)
        if (!linearServers.has(server) || !TICKET_READS.includes(tool)) continue
        reads.add(block.id)
      } else if (msg.type === 'user' && block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const call = block.tool_use_id
        if (!reads.delete(call) || isToolResultError(block) || isToolResultError(block.content)) continue
        linearRead = true
        for (const issue of issueRecords(block.content)) {
          const id = isTicketId(issue.identifier) ? issue.identifier : isTicketId(issue.id) ? issue.id : null
          if (!id || (isUuid(issue.uuid) && isUuid(issue.id) && issue.uuid.toLowerCase() !== issue.id.toLowerCase())) continue
          issues.push({
            id, uuid: issueUuid(issue),
            url: typeof issue.url === 'string' && isIssueUrl(issue.url, id) ? issue.url : undefined,
            prior: Array.isArray(issue.previousIdentifiers) ? issue.previousIdentifiers.filter(isTicketId) : [],
            ...issueStatus(issue),
          })
        }
      }
    }
  }
  return { result, linearRead, issues }
}

function defaultSpawn(bin: string, args: string[], opts: { cwd: string }): ChildLike {
  return spawnChild(bin, args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: claudeChildEnv() })
}
