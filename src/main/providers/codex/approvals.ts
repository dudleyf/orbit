import { maskCredentials } from '../../../shared/contextualReply'
import { isRecord } from '../../../shared/guards'
import type { DetailLine } from '../../../shared/pendingPrompt'
import type { RequestAnswer } from '../types'
import type { ServerRequest } from './protocol/ServerRequest'
import type { ItemGuardianApprovalReviewCompletedNotification } from './protocol/v2/ItemGuardianApprovalReviewCompletedNotification'
import type { McpServerElicitationRequestResponse } from './protocol/v2/McpServerElicitationRequestResponse'
import type { ToolRequestUserInputResponse } from './protocol/v2/ToolRequestUserInputResponse'
import { MCP_APPROVAL_QUESTION_PREFIX, MCP_ELICITATION_METHOD, QUESTION_METHOD } from './requests'

/** Only these display fields leave the adapter. Connector metadata can contain account details and tool arguments. */
interface ConnectorView {
  connector?: string
  tool?: string
  message?: string
  details?: DetailLine[]
}

export type ConnectorApproval = { view: ConnectorView } & (
  | { question?: undefined }
  | { question: { id: string; allow: string; deny: string } }
)

const REDACTED = '[redacted]'
const SENSITIVE_FIELD = /password|passwd|passphrase|secret|token|apikey|accesskey|privatekey|authorization|credential|cookie|sessionid/i
const CREDENTIAL_HEADER = /\b(?:proxy-authorization|authorization|set-cookie|cookie)[ \t]*:[^\r\n]*/gi
const CREDENTIAL_LABEL = /\b(?:[\w.-]+[_-])?(?:password|passwd|passphrase|secret|[\w-]*token|(?:api|access|private)[_ -]?key|authorization|credentials?|session[_ -]?id)["']?(?:\s*[:=]\s*|\s+is\s+)(?:bearer\s+|basic\s+)?(?:"(?:\\.|[^"\n])*"?|'(?:\\.|[^'\n])*'?|[^\s,;}"']+)/gi
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi
const NO_ACTION_DETAILS = { label: 'Codex provided no action details.' }

function displayText(value: unknown, limit = 800): string | undefined {
  if (typeof value !== 'string') return
  const plain = value.slice(0, 8192).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}]/gu, '')
  const masked = plain.replace(PRIVATE_KEY, REDACTED).replace(CREDENTIAL_HEADER, REDACTED).replace(CREDENTIAL_LABEL, REDACTED)
  const text = maskCredentials(masked)
    .replace(/data:[^\s;,]+;base64,[^\s]+/gi, '[attachment omitted]')
    .replace(/\s+/g, ' ').trim()
  return text.length > limit || value.length > 8192 ? `${text.slice(0, limit - 1)}…` : text || undefined
}

function displayDetailValue(row: Record<string, unknown>): string {
  if (!('value' in row)) return '[value unavailable]'
  // Use the wire field name for masking even when the display label is different.
  if ([row.name, row.display_name].some((name) => typeof name === 'string' &&
      (name.length > 160 || SENSITIVE_FIELD.test(name.replace(/[^\p{L}\p{N}]/gu, ''))))) return REDACTED
  const { value } = row
  if (typeof value === 'string') return displayText(value, 240) ?? (value === '' ? '""' : '[blank]')
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return String(value)
  return '[structured value omitted]'
}

/** Copy only the provider's display rows. Structured values can hide credentials behind arbitrary keys. */
function displayDetails(raw: unknown): DetailLine[] {
  if (!Array.isArray(raw) || !raw.length) return [NO_ACTION_DETAILS]
  const details: DetailLine[] = []
  for (const row of raw.slice(0, 8)) {
    if (!isRecord(row)) continue
    const label = displayText(row.display_name, 80) ?? displayText(row.name, 80)
    if (label) details.push({ label, code: displayDetailValue(row) })
  }
  if (!details.length) return [{ label: 'Codex provided no readable action details.' }]
  if (details.length < raw.length) details.push({ label: 'Some action details were omitted.' })
  return details
}

/** Codex-generated connector approvals are empty forms. Arbitrary forms, URLs and verification need other UI. */
export function connectorApproval(req: ServerRequest): ConnectorApproval | undefined {
  if (req.method === MCP_ELICITATION_METHOD) {
    const { mode, _meta: meta, serverName } = req.params
    if (mode !== 'form' || !isRecord(meta) || meta.codex_approval_kind !== 'mcp_tool_call' ||
        meta.codex_requires_user_input === true) return
    const { requestedSchema: schema, message } = req.params
    if (schema?.type !== 'object' || !isRecord(schema.properties) || Object.keys(schema.properties).length ||
        (schema.required != null && (!Array.isArray(schema.required) || schema.required.length))) return
    const view = {
      connector: displayText(meta.connector_name, 120) ?? displayText(serverName, 120),
      tool: displayText(meta.tool_title, 120) ?? displayText(meta.tool_name, 120),
      message: displayText(message),
      details: displayDetails(meta.tool_params_display),
    }
    if (view.tool || view.message) return { view }
  }
  if (req.method === QUESTION_METHOD && req.params.questions?.length === 1) {
    const [q] = req.params.questions
    if (!q || typeof q.id !== 'string' || !q.id.startsWith(MCP_APPROVAL_QUESTION_PREFIX)) return
    const labels = q.options?.map((o) => o.label) ?? []
    const allow = labels.find((label) => label === 'Allow' || label === 'Accept')
    const deny = labels.find((label) => label === 'Decline' || label === 'Deny') ?? labels.find((label) => label === 'Cancel')
    if (allow && deny) return { view: { message: displayText(q.question), details: [NO_ACTION_DETAILS] }, question: { id: q.id, allow, deny } }
  }
}

export function elicitationReply(allow: boolean): McpServerElicitationRequestResponse {
  return { action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null }
}

export function connectorApprovalReply(req: ConnectorApproval, answer: RequestAnswer): McpServerElicitationRequestResponse | ToolRequestUserInputResponse {
  if (answer.kind !== 'approval' || answer.decision === 'acceptForSession') throw new Error('This connector request needs a one-time decision')
  const allow = answer.decision === 'accept'
  const q = req.question
  return q ? { answers: { [q.id]: { answers: [allow ? q.allow : q.deny] } } } : elicitationReply(allow)
}

const outcomes = {
  approved: 'approved', denied: 'denied', timedOut: 'timed out while reviewing', aborted: 'was canceled while reviewing',
} as const
const actions = {
  command: 'a command', execve: 'a command', writeStdin: 'command input',
  applyPatch: 'file changes', networkAccess: 'network access', requestPermissions: 'extra permissions',
} as const

export function autoReviewNotice(params: ItemGuardianApprovalReviewCompletedNotification): string | undefined {
  const { review, action } = params
  if (!review || !Object.hasOwn(outcomes, review.status)) return
  const outcome = outcomes[review.status as keyof typeof outcomes]
  const connector = action?.type === 'mcpToolCall' ? displayText(action.connectorName, 120) ?? displayText(action.server, 120) : undefined
  const tool = action?.type === 'mcpToolCall' ? displayText(action.toolTitle, 120) ?? displayText(action.toolName, 120) : undefined
  const subject = action?.type === 'mcpToolCall'
    ? (tool ? `the tool ${tool}${connector ? ` in ${connector}` : ''}` : `a connector action${connector ? ` in ${connector}` : ''}`)
    : action && Object.hasOwn(actions, action.type) ? actions[action.type as keyof typeof actions] : 'an action'
  const reason = displayText(review.rationale)
  return `Codex automatic review ${outcome} ${subject}.${reason ? ` ${reason}` : ''}`
}
