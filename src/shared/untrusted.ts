/** Control characters that are not whitespace (whitespace ones collapse to a space instead). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g

/**
 * One safe line for untrusted text placed inside a fence: control characters go, whitespace (newlines included)
 * collapses to one space, angle brackets become lookalikes so nothing can close the fence, and the length is capped
 * at `max` characters (code points), ending with an ellipsis when cut.
 */
export function safeLine(text: string, max: number): string {
  return cap(neutralize(text.replace(CONTROL, '').replace(/\s+/g, ' ')).trim(), max)
}

/**
 * Untrusted multi-line text placed inside a fence: like safeLine, but lines stay lines. Line endings become \n,
 * tabs and other spacing control characters become spaces, trailing spaces go, a run of blank lines collapses to
 * one, other control characters go, angle brackets become lookalikes so nothing can close the fence, and the
 * length is capped at `max` characters (code points), ending with an ellipsis when cut.
 */
export function safeBlock(text: string, max: number): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL, '')
    .replace(/[\t\v\f\u2028\u2029]/g, ' ')
    .replace(/[ \u00a0]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
  return cap(neutralize(lines).trim(), max)
}

/** The maximum number of code points in a housekeeping agent message excerpt. */
export const AGENT_MESSAGE_CHARS = 4000

/** The last `max` characters of `text`, cut by code points so the end never starts inside a surrogate pair. */
export const endOf = (text: string, max: number): string => Array.from(text).slice(-max).join('')

const AGENT_MESSAGE_START_CHARS = 1000
const AGENT_MESSAGE_OMISSION = '\n\n[Middle of message omitted]\n\n'

/** Keep opening findings and leave most of the excerpt for conclusions and trailing questions. */
export function agentMessageBlock(text: string): string {
  const chars = Array.from(text)
  let excerpt = text
  if (chars.length > AGENT_MESSAGE_CHARS) {
    const endChars = AGENT_MESSAGE_CHARS - AGENT_MESSAGE_START_CHARS - AGENT_MESSAGE_OMISSION.length
    // Preserve the full tail when taking the opening would cut out a question it previously included.
    const displaced = chars.slice(Math.max(AGENT_MESSAGE_START_CHARS, chars.length - AGENT_MESSAGE_CHARS), -endChars).join('')
    excerpt = /[?？؟]/.test(displaced)
      ? chars.slice(-AGENT_MESSAGE_CHARS).join('')
      : chars.slice(0, AGENT_MESSAGE_START_CHARS).join('') + AGENT_MESSAGE_OMISSION + chars.slice(-endChars).join('')
  }
  return `<agent_message>\n${safeBlock(excerpt, AGENT_MESSAGE_CHARS)}\n</agent_message>`
}

const neutralize = (text: string): string => text.replace(/</g, '\u2039').replace(/>/g, '\u203a')

/** What `cap` ends a text it cut with. */
export const ELLIPSIS = '\u2026'

/** `text` cut to `max` characters (code points), trailing spaces dropped, ending with an ellipsis when cut. */
export function cap(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length > max ? `${chars.slice(0, max).join('').trimEnd()}${ELLIPSIS}` : text
}
