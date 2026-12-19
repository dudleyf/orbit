import { HEADING_RE, QUOTE_RE, RULE_RE, fenceOf, isClosingFence, leadingWhitespace, listItemOf, startsNonHeadingBlock } from '../../shared/parseMarkdown'

type BlockKind = 'code' | 'quote' | 'heading' | 'list' | 'rule'
interface Run {
  kind: BlockKind | undefined
  text: string
}

/** Decoration runs preserve the source and its line breaks for textarea wrapping. */
export function composerMarkdown(text: string): Run[] | null {
  const runs: Run[] = []
  let fence: string | undefined
  const listIndents: number[] = []
  let listBodyBlank = false
  let styled = false

  const lines = text.split(/\r\n?|\n/)
  for (const [index, line] of lines.entries()) {
    const syntax = line.replace(/\t/g, '    ')
    let listIndent = listIndents.at(-1) ?? 0
    const leading = listIndent ? leadingWhitespace(syntax) : 0
    if (listIndent) {
      // A blank belongs to the item continued on the next line. A dedent may close only a sublist.
      const blank = !syntax.trim()
      const indent = blank ? leadingWhitespace((lines[index + 1] ?? '').replace(/\t/g, '    ')) : leading
      while (indent < listIndent) {
        const parent = listIndents.at(-2) ?? 0
        const content = syntax.slice(Math.min(indent, parent))
        // Plain text can continue an item even without its indentation.
        if (!blank && !listBodyBlank && !HEADING_RE.test(content) && !startsNonHeadingBlock(content)) break
        listIndents.pop()
        listIndent = parent
        listBodyBlank = false // The parent contains the child marker even when the child has no text.
        fence = undefined
      }
      listBodyBlank = blank
    }
    const continuesCode = Boolean(fence)
    let kind: BlockKind | undefined
    if (fence) {
      kind = 'code'
      if (isClosingFence(syntax, fence)) fence = undefined
    } else {
      const content = syntax.slice(Math.min(listIndent, leading))
      fence = fenceOf(content)?.mark
      kind = fence ? 'code' : lineMarker(content)
      if (!kind) {
        const item = listItemOf(content)
        if (item) {
          listIndents.push(listIndent + item.indent)
          listBodyBlank = !item.text
          fence = fenceOf(item.text)?.mark
          if (fence) kind = 'code'
          else if (item.hasSeparator) kind = 'list'
        }
      }
    }

    styled ||= kind !== undefined
    const previous = runs.at(-1)
    const joins = kind === 'code' ? continuesCode : kind !== 'heading' && kind !== 'rule'
    if (joins && previous && previous.kind === kind) previous.text += '\n' + line
    else runs.push({ kind, text: line })
  }
  return styled ? runs : null
}

function lineMarker(line: string): BlockKind | undefined {
  if (RULE_RE.test(line)) return 'rule'
  if (QUOTE_RE.test(line)) return 'quote'
  const heading = HEADING_RE.exec(line)?.[0]
  if (heading && heading.length < line.length) return 'heading'
}
