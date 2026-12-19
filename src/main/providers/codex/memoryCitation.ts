import { parseMarkdown, type Block } from '../../../shared/parseMarkdown'

const OPEN = /<oai-mem-citation>\s*<citation_entries>/g
const ENTRY = /^[^<\r\n]+:\d+-\d+\|note=\[.*\]$/
const CLOSE = '</oai-mem-citation>'
const FOOTER_END = /<\/citation_entries>\s*<rollout_ids>[^<]*<\/rollout_ids>\s*<\/oai-mem-citation>$/
const FENCE_LINE_END = /(?:^|[\r\n])[ \t>]*(?:`{3,}|~{3,})[ \t]*$/
const FOOTER_TAG = '<oai-mem-citation>'

function lastBlock(blocks: Block[]): Block | undefined {
  const block = blocks.at(-1)
  if (block?.t === 'list') return lastBlock(block.items.at(-1)!)
  if (block?.t === 'quote' || block?.t === 'details') return lastBlock(block.c)
  return block
}

function isFenced(answer: string): boolean {
  if (!/```|~~~/.test(answer)) return false
  // Check the tag at its original indentation. A footer attached to a bare fence marker may follow its close.
  const separator = FENCE_LINE_END.test(answer) ? '\n' : ''
  const block = lastBlock(parseMarkdown(`${answer}${separator}${FOOTER_TAG}`))
  return block?.t === 'code' && block.v.endsWith(FOOTER_TAG)
}

/** Hide Codex's trailing provenance footer, including when it starts on the answer's last line. */
export function withoutMemoryCitation(text: string): string {
  const trimmed = text.trimEnd()
  if (!trimmed.endsWith(CLOSE)) return text
  const closing = FOOTER_END.exec(trimmed)
  if (!closing) return text
  // Earlier examples may omit rollout IDs. Never consume a previous entries section as part of a note.
  let offset = 0
  const before = trimmed.slice(0, closing.index)
  for (const end of before.matchAll(/<\/citation_entries>\s*(?=<rollout_ids>|<\/oai-mem-citation>)/g)) {
    offset = end.index + end[0].length
  }
  const tail = before.slice(offset)
  // A note can quote even the start of another entry. Take the first opening with only entries after it.
  for (const opening of tail.matchAll(OPEN)) {
    const entries = tail.slice(opening.index + opening[0].length).trim()
    if (entries && !entries.split(/\r?\n/).every((line) => ENTRY.test(line.trim()))) continue
    const answer = text.slice(0, offset + opening.index)
    return isFenced(answer) ? text : answer.trimEnd()
  }
  return text
}
