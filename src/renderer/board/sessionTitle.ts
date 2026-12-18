import { TICKET_ID } from '../../shared/tickets'

const leadingKey = new RegExp(String.raw`^\s*(?:\[(${TICKET_ID})\]|(${TICKET_ID}))(?:\s*[:–—-]\s*|\s+)([\s\S]+)$`)
const anotherKey = new RegExp(String.raw`\b${TICKET_ID}\b`)

/** A display prefix, kept in the original title whenever it could refer to more than one issue. */
export function splitSessionTitle(raw: string): { text: string; key?: string } {
  const prefix = leadingKey.exec(raw)
  const text = prefix?.[3]?.trim()
  if (!prefix || !text || !/[\p{L}\p{N}]/u.test(text) || anotherKey.test(text)) return { text: raw }
  return { text, key: prefix[1] ?? prefix[2] }
}

/** Match literal identifiers from visible chips, including keys outside the ticket naming scheme. */
export function titleWithReferences(raw: string, chips: { key: string; collapseLeadingKey: boolean }[]): string {
  const line = raw.trimStart()
  let shortened: string | undefined
  for (const { key, collapseLeadingKey } of chips) {
    const prefix = line.startsWith('[' + key + ']') ? '[' + key + ']' : key
    if (!line.startsWith(prefix)) continue
    const rest = line.slice(prefix.length)
    const separator = /^(?:\s*[:–—-]\s*|\s+)/.exec(rest)
    if (!separator) continue
    const text = rest.slice(separator[0].length).trim()
    if (shortened || !collapseLeadingKey || !/[\p{L}\p{N}]/u.test(text) ||
        anotherKey.test(text) || chips.some(chip => text.includes(chip.key))) return raw
    shortened = text
  }
  return shortened ?? raw
}
