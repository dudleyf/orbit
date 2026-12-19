import { parseFileLines } from '../../shared/attachments'
import { CONTEXTUAL_REPLY_MAX, contextualReplyText, maskCredentials } from '../../shared/contextualReply'
import { splitShellBlocks } from '../../shared/shell'
import { FENCED_BLOCK } from '../../shared/parseMarkdown'
import { AGENT_MESSAGE_CHARS, agentMessageBlock, endOf, safeBlock } from '../../shared/untrusted'
import { DOCUMENT_PROMPT, FILE_PROMPT, IMAGE_PROMPT, PDF_PROMPT, typedText } from '../providers/claude/history'
import { unwrapDelegation } from '../providers/codex/delegation'
import { HousekeepingOffError, type Housekeeper, type WaitingOutput } from './types'

const REQUEST_CHARS = 2000
// Strip private blocks before taking an excerpt. Above this limit a cut could start inside a private block.
const MAX_TRANSCRIPT_CHARS = 64 * 1024
const ATTACHMENT_PROMPTS = new Set([DOCUMENT_PROMPT, FILE_PROMPT, IMAGE_PROMPT, PDF_PROMPT])
const PRIVATE_BLOCK = /<(orbit_context|oai-mem-citation|environment_context|user_instructions|permissions instructions|tool_result|tool_output|bash-input|bash-stdout|bash-stderr|system-reminder)(?:\s[^>]*)?>[\s\S]*?(?:<\/\1>|$)/gi
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi

function transcriptText(text: string): string {
  if (text.length > MAX_TRANSCRIPT_CHARS) return ''
  const raw = text.startsWith('You are working on a shift: the user handed this off')
    ? text.split('\n\nTask:\n')[1] ?? ''
    : text
  const typed = splitShellBlocks(typedText(raw)).text
  const withoutFiles = parseFileLines(parseFileLines(typed, 'start').text, 'end').text
  return maskCredentials(withoutFiles.replace(PRIVATE_BLOCK, '').replace(PRIVATE_KEY, '').replace(FENCED_BLOCK, ''))
    .replace(/data:[^\s;,]+;base64,[^\s]+/gi, '[attachment omitted]').trim()
}

export interface TurnAssessment {
  waiting: boolean
  reply: string | null
}

// Repeated log lines can push a later correction out of the excerpt. Keep one copy of each run.
function compactRepeats(text: string): string {
  if (text.length <= AGENT_MESSAGE_CHARS) return text
  return text.replace(/^([^\n]+\n)(?:\1){2,}/gm, '$1[Repeated lines omitted]\n')
}

const words = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** Both judgments use the same existing call. A failed classification gets the existing retry. */
export async function assessWaiting(
  housekeeper: Housekeeper, finalMessage: string, request?: string | null,
  { current = () => true, suggest = () => true }: { current?(): boolean; suggest?(): boolean } = {},
): Promise<TurnAssessment> {
  // An oversized transcript is clipped before sanitizing. Keep its original tail-only excerpt and omit the request.
  const oversized = finalMessage.length > MAX_TRANSCRIPT_CHARS
  const answerText = transcriptText(oversized ? finalMessage.slice(-AGENT_MESSAGE_CHARS * 2) : finalMessage)
  if (!answerText) return { waiting: false, reply: null }
  const answer = agentMessageBlock(oversized ? endOf(answerText, AGENT_MESSAGE_CHARS) : compactRepeats(answerText))
  let user: string | undefined
  const once = async (): Promise<TurnAssessment> => {
    if (!current()) throw new HousekeepingOffError()
    const wantsReply = !oversized && suggest()
    if (wantsReply && user === undefined) {
      const userText = request && request.length <= MAX_TRANSCRIPT_CHARS ? transcriptText(unwrapDelegation(request)) : ''
      user = ATTACHMENT_PROMPTS.has(userText) ? '' : safeBlock(userText.slice(0, REQUEST_CHARS * 2), REQUEST_CHARS)
    }
    const disabled = `<reply_disabled/>\n\n${answer}`
    const input = wantsReply && user ? `<user_request>\n${user}\n</user_request>\n\n${answer}` : answer
    const { value } = await housekeeper.run<WaitingOutput>('waiting', wantsReply ? input : disabled, () => {
      if (!current()) throw new HousekeepingOffError()
      return wantsReply && suggest() ? input : disabled
    })
    if (typeof value?.waiting !== 'boolean') throw new Error('housekeeping waiting: malformed classification')
    const reply = !value.waiting && wantsReply && suggest() ? contextualReplyText(value.reply) : null
    const key = reply ? words(reply) : ''
    const repeated = key && [user, answerText].some((message) => message && message.length <= CONTEXTUAL_REPLY_MAX * 4 && key === words(message))
    return { waiting: value.waiting, reply: repeated ? null : reply }
  }
  return once().catch((err: unknown) => {
    if (err instanceof HousekeepingOffError) throw err
    return once()
  })
}

/** Waiting-only callers still receive a boolean. */
export async function judgeWaiting(housekeeper: Housekeeper, finalMessage: string): Promise<boolean> {
  return (await assessWaiting(housekeeper, finalMessage)).waiting
}
