import type { Activity } from '../shared/shell'

const label = (raw?: string) => {
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return ''
  const text = Buffer.from(raw, 'base64').toString()
  return /[\p{Cc}\p{Cf}\uFFFD]/u.test(text) ? '' : text.slice(0, 180)
}

/** Display-only subset of OSC 7501. A report never authorizes input or creates an approval. */
export class ProgramStatus {
  private pending = ''
  private records = new Map<string, Activity>()

  list(): Activity[] {
    return [...this.records.values()]
  }

  end() {
    const size = this.records.size
    for (const [id, record] of this.records) {
      if (record.state === 'working' || record.state === 'blocked') this.records.delete(id)
    }
    return size !== this.records.size
  }

  feed(chunk: string): boolean {
    if (!this.pending && !chunk.includes('\x1b')) return false
    const input = this.pending + chunk
    const start = input.lastIndexOf('\x1b]')
    this.pending = input.endsWith('\x1b') ? '\x1b' : ''
    if (start >= 0 && input.length - start <= 4096 && !/\x07|\x1b\\/.test(input.slice(start))) this.pending = input.slice(start)
    let changed = false
    for (const match of input.matchAll(/\x1b\](7501;[^\x07\x1b]{1,4096}|133;A[^\x07\x1b]*)(?:\x07|\x1b\\)/g)) {
      if (match[1].startsWith('133;')) {
        changed = this.end() || changed
        continue
      }
      const fields = new Map(match[1].slice(5).split(':').map((pair) => {
        const eq = pair.indexOf('=')
        return [pair.slice(0, eq).trim(), pair.slice(eq + 1).trim()]
      }))
      const id = fields.get('id') ?? ''
      if (fields.has('id') && (id.length > 160 || id.split('/').some((part) => !/^[\w.+-]{1,32}$/.test(part)))) continue
      const state = fields.get('state')
      if (state === 'clear' || state === 'idle') {
        for (const key of this.records.keys()) {
          if (key === id || (state === 'clear' && (!id || key.startsWith(id + '/')))) changed = this.records.delete(key) || changed
        }
      } else if (state === 'working' || state === 'blocked' || state === 'done' || state === 'error') {
        if (this.records.size >= 32 && !this.records.has(id)) continue
        const name = label(fields.get('title')) || id || 'Program'
        const progress = fields.get('progress') ?? ''
        const percent = /^(?:\d{1,2}|100)$/.test(progress) && (state === 'working' || state === 'blocked') ? progress + '%' : ''
        const detail = label(fields.get('msg'))
        this.records.set(id, { state, text: [name, percent, detail].filter(Boolean).join(' · ') })
        changed = true
      }
    }
    return changed
  }
}
