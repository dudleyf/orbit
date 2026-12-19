export const CONTEXTUAL_REPLY_MAX = 240

const DIRECT_RISK = /^(?:(?:yes|okay|ok|sure)[,.! ]+|(?:please|(?:can|could|would|will) you|let['’]s)\s+)*(?:go ahead\b|i (?:approve|authorize|confirm|choose|pick)\b|(?:proceed|go) with\b|(?:choose|pick|select|use) (?:the )?option\b|(?:allow|approve|authorize|deploy|release|publish|post|send|email|submit|merge|push|delete|drop|erase|wipe|overwrite|transfer)\b|remove (?:all|every|the files|the records|the database)\b)/i
const CREDENTIAL_VALUE = String.raw`(?:"(?:\\.|[^"\n])*"?|'(?:\\.|[^'\n])*'?|[^\s,;}"']+)`
const ENV_ASSIGNMENT = new RegExp(String.raw`(\b[A-Z][A-Z0-9_]+[ \t]*=[ \t]*)` + CREDENTIAL_VALUE, 'g')
const CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(\b(?:[\w-]+[_-])?(?:password|passwd|secret|token|(?:api|access|private)[_ -]?key|authorization)["']?[ \t]*=[ \t]*)` +
  CREDENTIAL_VALUE, 'gi',
)
const LABELED_SECRET = new RegExp(
  String.raw`(\b(?:[\w-]+[_-])?(?:password|passwd|secret|token|(?:api|access|private)[_ -]?key|authorization)["']?[ \t]*:[ \t]*)` +
  String.raw`("(?:\\.|[^"\n])*"?|'(?:\\.|[^'\n])*'?|[^\s,;}"']+(?=[ \t]*(?:$|[\n,;}#])))`,
  'gi',
)
const TOKEN = /\bBearer[ \t]+[\w./-]+|\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|github_pat_[\w]+|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/gi
const URL_AUTH = /(:\/\/)[^\s/]+:[^\s/]+@/g

/** Mask values while leaving surrounding prose, including questions about credentials. */
export function maskCredentials(text: string): string {
  return text.replace(ENV_ASSIGNMENT, '$1[redacted]').replace(CREDENTIAL_ASSIGNMENT, '$1[redacted]')
    .replace(LABELED_SECRET, '$1[redacted]')
    .replace(TOKEN, '[redacted]').replace(URL_AUTH, '$1[redacted]@')
}

/** A hint can be sent with Enter. Reject commands, markup, hidden characters and known credential forms. */
export function contextualReplyText(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > CONTEXTUAL_REPLY_MAX * 2 ||
    /[\p{Cc}\p{Zl}\p{Zp}\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(value)) return null
  const text = value.trim()
  if (!/^[\p{L}\p{N}¿¡]/u.test(text) || !/\p{L}/u.test(text) || Array.from(text).length > CONTEXTUAL_REPLY_MAX ||
    /[<>`]|\]\(|https?:\/\/|\b(?:sudo\s|rm\s+-\w*r|git\s+push|DROP\s+(?:TABLE|DATABASE))\b/i.test(text) || DIRECT_RISK.test(text) || maskCredentials(text) !== text || /\[redacted\]|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text)) return null
  return text
}
