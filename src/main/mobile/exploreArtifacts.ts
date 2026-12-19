import { basename, isAbsolute, relative } from 'node:path'
import { toUSVString } from 'node:util'
import { isRecord } from '../../shared/guards'

export function excerpt(text: string, limit: number) {
  return toUSVString(text).slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')
}

// Render recorded text as text. Strip common local absolute path forms from
// prose, too. Structured file references take the stricter project check below.
export function recordedText(text: string) {
  return toUSVString(text)
    .replace(/!\[[^\]\n]*\]\(data:image\/[^\s)]+\)/gi, '[Embedded image]')
    .replace(/file:\/\/[^\s"'<>\x60)]+|(?<![\w/:])(?:~\/|\/(?!\/))[^\s"'<>\x60)]+/g, '[local path]')
}

export const toolLabel = (name: unknown) =>
  typeof name === 'string' && /^[\w .:-]{1,100}$/.test(name) ? name : 'Tool call'

interface Artifact {
  kind: 'file' | 'code' | 'diff' | 'image'
  title: string
  content?: string
  truncated?: boolean
}

function scopedName(folder: string, path: unknown) {
  if (typeof path !== 'string' || path.length > 1024 || /[:\\\x00-\x1f\x7f]/.test(path)) return
  const local = isAbsolute(path) ? relative(folder, path) : path
  if (!local || isAbsolute(local) || local.split('/').some(part => !part || part === '..' || part === '.')) return
  return excerpt(local, 160)
}

// These are previews of recorded bytes. Even a path emitted by a tool can
// point to a symlink or a later replacement, so it supplies a label only.
export function artifacts(folder: string, type: string, event: unknown): Artifact[] {
  if (!isRecord(event)) return []
  if ((type === 'tool.started' || type === 'files.written') && Array.isArray(event.paths)) {
    const names = new Set(event.paths.slice(0, 16).map(path => scopedName(folder, path)))
    return [...names].flatMap(title => title ? [{ kind: 'file', title }] : [])
  }
  if (type !== 'message' || event.role !== 'assistant' || typeof event.text !== 'string') return []

  const found: Artifact[] = []
  // Large recordings still have full History. Extract previews from a bounded prefix.
  const source = event.text.slice(0, 160_000)
  let fence: { marker: string; info: string; start: number } | undefined
  for (const match of source.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    const line = match[0].trimEnd()
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})$/.exec(line)?.[1]
      if (!closing || closing[0] !== fence.marker[0] || closing.length < fence.marker.length) continue
      const text = source.slice(fence.start, match.index)
      if (text.trim()) {
        const [language = '', label] = fence.info.split(/\s+/, 2)
        const diff = /^(diff|patch)$/i.test(language) || /^(diff --git |--- [^\n]+\n\+\+\+ )/.test(text)
        const name = label && basename(label)
        const title = name && /^[\w.-]{1,100}$/.test(name) ? name : diff ? 'Recorded diff' : 'Code block'
        const safe = recordedText(text)
        found.push({ kind: diff ? 'diff' : 'code', title, content: excerpt(safe, 8000), truncated: safe.length > 8000 })
      }
      fence = undefined
    } else {
      const opened = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
      if (opened) {
        fence = { marker: opened[1]!, info: opened[2]!.trim(), start: match.index + match[0].length }
        continue
      }
      for (const image of line.matchAll(/!\[[^\]]*\]\(data:image\/(png|jpeg);base64,([A-Za-z0-9+/]{1,32000}={0,2})\)/g)) {
        const data = image[2]!
        if (data.length % 4 || !(image[1] === 'png' ? data.startsWith('iVBORw0KGgo') : data.startsWith('/9j/'))) continue
        found.push({ kind: 'image', title: 'Embedded image', content: data })
        if (found.length === 16) break
      }
    }
    if (found.length === 16) break
  }
  return found
}
