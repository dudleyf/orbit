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
