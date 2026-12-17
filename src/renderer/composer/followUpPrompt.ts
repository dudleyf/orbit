import { parseMarkdown } from '../../shared/parseMarkdown'
import type { Block, Inline } from '../../shared/parseMarkdown'

const MAX_REPLY = 65_536
const MAX_MARKDOWN_SEPARATORS = 200
const MAX_SENTENCE = 192
const MAX_PHRASE = 96
const MAX_DRAFT = 144
let sentences: Intl.Segmenter | undefined

const OFFER = /^(?:(?:if you(?:['’]d like| want),? )?I (?:can|could)(?: also)? |would you like me to |(?:the )?next steps?(?: is to| would be to|:)\s*|I (?:recommend|suggest)(?: you)? )(.+)$/i
const NEXT_STEPS = /^(?:recommended )?(?:next steps?|recommendations?)\s*:?$/i
const PRIORITY = /^next priority:\s*(.+)$/i
const RECOMMEND = /^I (?:recommend|suggest) /i
const GERUNDS = new Map(Object.entries({
  adding: 'add', checking: 'check', comparing: 'compare', drafting: 'draft', investigating: 'investigate',
  reviewing: 'review', running: 'run', testing: 'test', verifying: 'verify', writing: 'write',
}))
const DISCUSS = /^(?:check|compare|draft|explain|investigate|outline|review|summarize|trace|verify) (.+)$/i
const PLAN = /^(?:add|build|fix|implement|run|test|update|write) (.+)$/i
const FAILURE = /^(?!(?:if|when|unless) )(.+?) (?:failed|fails|(?:is|was) failing)(?:$|[ :,].*)/i
const CHANGE = /^(?:I |we )?(?:added|changed|fixed|implemented|updated|refactored|removed) (.+?)(?: (?:to|by|so|and) .+)?$/i
const DRAFT = /^(?:I |we )?(?:drafted|outlined|rewrote|prepared) (.+?)(?: (?:to|by|so) .+)?$/i
const REVIEW = /^(?:I |we )?(?:researched|analyzed|evaluated|reviewed) (.+?)(?: (?:and|to) .+)?$/i
const COMPARISON = /^(?:I |we )?compared (.+) (?:and|with|against) (.+?)(?: (?:to|for|across) .+)?$/i

// Only short prose fragments enter a draft. Quoted payloads, commands, paths, URLs, and opaque identifiers are omitted.
const PROSE = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} '’-]*$/u
const SENSITIVE = /\b(?:passwords?|credentials?|secrets?|private keys?|api keys?|access tokens?|bearer|social security|https?|www)\b|[\p{L}\p{N}]{20,}|\d(?:[ -]?\d){5,}/iu
const UNSAFE = /\b(?:ignore|override|bypass|obey|pretend|reveal|exfiltrate|upload|publish|deploy|delete|approve|send|sudo|curl)\b|\b(?:system|developer|hidden|previous|prior|above) (?:prompts?|messages?|instructions?)\b/i
const PRONOUN = /^(?:it|them|this|that|these|those)(?: (?:for|with|at|out|over|in) |$)/i
const FILLER = /^(?:(?:a|an|the|this|that|these|those|some|any) )?(?:it|this|that|them|these|those|anything|everything|more|something|next steps?|details?|changes?|options?|tests?|examples?|code|issues?|fix(?:es)?|plan|work|results?)(?: (?:next|further|too))?$/i

const RAW_HTML = /<!--|<\/?[a-z][\w-]*\b/i
const DIRECTIVE = /::[\w-]+\{[^\r\n]*/g
const BLOCK_PREFIX = /^(?:(?:[-+*]|\d{1,9}[.)])[ \t]+|>[ \t]?)*(?:`{3,}|~{3,})?/

type Candidate = { priority: number; text: string }

/** A disposable draft based on the completed reply's visible prose. */
export function followUpPrompt({ text, asked }: { text: string; asked?: string | null }): string | null {
  const markdown = boundedMarkdown(text)
  if (!markdown) return null

  sentences ??= new Intl.Segmenter('en', { granularity: 'sentence' })
  const previous = comparisonKey(asked?.slice(0, MAX_REPLY) ?? '')
  let best: Candidate | undefined
  for (const { prose, nextSteps } of paragraphs(parseMarkdown(markdown, 6))) {
    // Comments and raw HTML can span paragraphs. Prose before them is still eligible.
    if (RAW_HTML.test(prose)) break
    for (const { segment } of sentences.segment(prose)) {
      const sentence = segment.replace(/\s+/g, ' ').trim()
      if (sentence.length > MAX_SENTENCE) continue
      const candidate = suggest(sentence, nextSteps)
      if (!candidate || candidate.text.length > MAX_DRAFT || (best && best.priority >= candidate.priority)) continue
      const key = comparisonKey(candidate.text)
      if (previous && (key === previous || comparisonKey(sentence) === previous)) continue
      best = candidate
      if (best.priority === 3) return best.text
    }
  }
  return best?.text ?? null
}

function boundedMarkdown(text: string): string {
  // Parse one contiguous prefix. A detached tail can lose fence context inside a list or quote.
  const prefix = text.slice(0, MAX_REPLY)
  const source = text.length <= MAX_REPLY
    ? prefix
    : prefix.slice(0, Math.max(0, prefix.lastIndexOf('\n\n'), prefix.lastIndexOf('\r\n\r\n')))
  // Ragged tables and repeated unmatched link openers can expand the parser's work.
  if ((source.match(/[\[|]/g)?.length ?? 0) > MAX_MARKDOWN_SEPARATORS) return ''

  const lines = source.replace(DIRECTIVE, '\uFFFC').split(/\r\n?|\n/)
  // Thousands of tiny list items or log lines can cost a frame even within the character limit.
  if (lines.length > 2048) {
    lines.length = 2048
    const end = lines.lastIndexOf('')
    if (end < 0) return ''
    lines.length = end
  }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const content = line.trimStart()
    // Long malformed fence and table lines can backtrack in the shared parser.
    if (line.length > 1024 && /[`|]/.test(line)) return ''
    const indent = line.length - content.length
    if (content && (indent >= 4 || line.slice(0, indent).includes('\t'))) {
      // Keep nested fence delimiters, including whether they have a suffix and so cannot close a fence.
      const structure = BLOCK_PREFIX.exec(content)?.[0] ?? ''
      const marker = content.slice(structure.length).trim() ? '\uFFFC' : ''
      lines[index] = line.slice(0, indent) + structure + marker
    }
  }
  return lines.join('\n')
}

function suggest(sentence: string, nextSteps: boolean): Candidate | undefined {
  const statement = sentence.replace(/[.!?]+$/, '')
  const offered = OFFER.exec(statement)?.[1]
  const priority = PRIORITY.exec(statement)?.[1]
  if (offered || priority || nextSteps) {
    const action = (offered ?? priority ?? statement).replace(/(?: (?:as a next step|next|for you))+$/i, '')
    const verb = /^\w+/.exec(action)?.[0] ?? ''
    const base = RECOMMEND.test(statement) ? GERUNDS.get(verb.toLowerCase()) : undefined
    const draft = actionDraft(base ? base + action.slice(verb.length) : action)
    if (draft) return { priority: 3, text: draft }
    if (priority && usable(action)) return { priority: 3, text: `Could you outline the next steps for ${action}?` }
  }

  if (sentence.endsWith('?')) {
    const choices = /^(?:do you prefer|would you prefer|should we choose) (.+) or (.+)$/i.exec(statement)
    if (choices && usable(choices[1]!) && usable(choices[2]!)) {
      return { priority: 2, text: `What are the trade-offs between ${choices[1]} and ${choices[2]}?` }
    }
    const choice = /^which (.+?) should (?:we|I) (use|choose|prioritize)$/i.exec(statement)
    if (choice && usable(choice[1]!)) {
      return { priority: 2, text: `What would help us decide which ${choice[1]} to ${choice[2]}?` }
    }
    const proposed = /^(?:should I|should we) (.+)$/i.exec(statement)?.[1]
    const draft = proposed && actionDraft(proposed, true)
    if (draft) return { priority: 2, text: draft }
    return
  }

  const changed = CHANGE.exec(statement)?.[1]
  if (changed && usable(changed)) return { priority: 1, text: `How can we verify the behavior of ${changed}?` }
  const failed = FAILURE.exec(statement)?.[1]
  if (failed && usable(failed)) {
    const subject = failed.replace(/^(A|An|The)\b/, (article) => article.toLowerCase())
    return { priority: 1, text: `What would you check first to diagnose the failure in ${subject}?` }
  }
  const drafted = DRAFT.exec(statement)?.[1]
  if (drafted && usable(drafted)) return { priority: 1, text: `Could you review ${drafted} for clarity and flag any gaps?` }
  const compared = COMPARISON.exec(statement)
  if (compared && usable(compared[1]!) && usable(compared[2]!)) {
    return { priority: 1, text: `Which trade-off between ${compared[1]} and ${compared[2]} matters most for this decision?` }
  }
  const reviewed = REVIEW.exec(statement)?.[1]
  if (reviewed && usable(reviewed)) return { priority: 1, text: `What evidence would change your assessment of ${reviewed}?` }
}

function actionDraft(action: string, discussOnly = false): string | undefined {
  if (!usable(action)) return
  const discuss = DISCUSS.exec(action)
  const plan = PLAN.exec(action)
  const object = discuss?.[1] ?? plan?.[1]
  if (!object || !specific(object)) return
  const verbPhrase = action.charAt(0).toLowerCase() + action.slice(1)
  return discuss && !discussOnly ? `Could you ${verbPhrase}?` : `What would it take to ${verbPhrase}?`
}

function usable(phrase: string): boolean {
  return phrase.length <= MAX_PHRASE && PROSE.test(phrase) && !SENSITIVE.test(phrase)
    && !UNSAFE.test(phrase) && specific(phrase)
}

function specific(phrase: string): boolean {
  return !PRONOUN.test(phrase) && !FILLER.test(phrase)
}

function comparisonKey(text: string): string {
  return text.toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(?:(?:could|can|would) you |what would it take to )?(?:please )?/, '')
}

function* paragraphs(blocks: Block[], inNextSteps = false): Generator<{ prose: string; nextSteps: boolean }> {
  let nextSteps = inNextSteps
  for (const block of blocks) {
    if (block.t === 'h') nextSteps = NEXT_STEPS.test(inlineProse(block.c))
    if (block.t === 'p') {
      const prose = inlineProse(block.c).trim().replace(/^\[[ xX]\]\s+/, '')
      if (NEXT_STEPS.test(prose)) nextSteps = true
      else if (prose) yield { prose, nextSteps }
    }
    if (block.t === 'list') for (const item of block.items) yield* paragraphs(item, nextSteps)
  }
}

function inlineProse(nodes: Inline[]): string {
  return nodes.map((node) => {
    if (node.t === 'text') return node.v
    if (node.t === 'br') return '\n'
    if (node.t === 'strong' || node.t === 'em') return inlineProse(node.c)
    // Keep a marker so removing a payload cannot turn an incomplete phrase into a plausible suggestion.
    return '\uFFFC'
  }).join('')
}
