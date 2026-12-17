import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, isUuid } from '../shared/guards'
import { MAX_DEFINITION_BYTES, parsePortableDefinition, type AgentDraft, type Revision } from '../shared/portableAgents'
import { privateDirRefusal, writePrivateJson } from './fsAtomic'
import { isMissing } from './fsErrors'

/** Files are private to the user. Never follow a link supplied in a draft or by a local replacement. */
function directory(path: string, create = false) {
  if (create) mkdirSync(path, { recursive: true, mode: 0o700 })
  if (privateDirRefusal(path)) throw new Error('Expected a private agent folder owned by this user.')
  return path
}

export function readAgentJson(path: string): unknown {
  const st = lstatSync(path)
  if (!st.isFile() || st.size > MAX_DEFINITION_BYTES * 2) throw new Error('Choose a small, regular Orbit agent JSON file.')
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** The current record is the commit point. If an archive write alone succeeded, the next save replaces it. */
export class PortableAgents {
  constructor(private home: () => string) {}
  private get root() {
    return join(this.home(), 'agents')
  }

  private folder(id: string, create = false) {
    if (!isUuid(id)) throw new Error('Invalid agent ID.')
    return directory(join(directory(this.root, create), id), create)
  }

  private read(id: string, archive?: number): AgentDraft {
    const raw = readAgentJson(join(this.folder(id), archive ? archive + '.json' : 'definition.json'))
    if (
      !isRecord(raw) ||
      raw.id !== id ||
      !Number.isSafeInteger(raw.revision) ||
      raw.revision === Number.MAX_SAFE_INTEGER ||
      typeof raw.revision !== 'number' ||
      raw.revision < 1 ||
      (archive && raw.revision !== archive) ||
      typeof raw.updatedAt !== 'string'
    )
      throw new Error('Invalid local revision.')
    return { id, revision: raw.revision, updatedAt: raw.updatedAt, definition: parsePortableDefinition(raw.definition) }
  }

  list() {
    const drafts: AgentDraft[] = [],
      problems: string[] = []
    let ids: string[]
    try {
      ids = readdirSync(directory(this.root))
    } catch (e) {
      if (isMissing(e)) return { drafts, problems }
      throw e
    }
    for (const id of ids.filter(isUuid)) {
      try {
        drafts.push(this.read(id))
      } catch {
        problems.push('Could not read local agent ' + id + '. Its files were left in place.')
      }
    }
    drafts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { drafts, problems }
  }

  private current(previous: Revision) {
    const draft = this.read(previous.id)
    if (draft.revision !== previous.revision) throw new Error('This agent changed. Reopen it before saving or removing it.')
    return draft
  }

  save(raw: unknown, previous?: Revision): AgentDraft {
    const definition = parsePortableDefinition(raw)
    const prior = previous === undefined ? null : this.current(previous)
    const id = prior?.id ?? randomUUID()
    const dir = this.folder(id, !prior)
    if (prior) writePrivateJson(join(dir, prior.revision + '.json'), prior)
    const draft = { id, definition, revision: (prior?.revision ?? 0) + 1, updatedAt: new Date().toISOString() }
    writePrivateJson(join(dir, 'definition.json'), draft)
    return draft
  }

  history(id: string) {
    const current = this.read(id)
    return [
      current,
      ...readdirSync(this.folder(id))
        .filter((n) => /^[1-9]\d*\.json$/.test(n))
        .map((n) => parseInt(n, 10))
        .filter((r) => r < current.revision)
        .sort((a, b) => b - a)
        .map((r) => this.read(id, r)),
    ]
  }

  remove(previous: Revision) {
    this.current(previous)
    const dir = this.folder(previous.id)
    const names = readdirSync(dir).filter((n) => n !== 'definition.json')
    if (
      names.some((n) => !/^[1-9]\d*\.json$/.test(n) || Number(n.slice(0, -5)) > previous.revision || !lstatSync(join(dir, n)).isFile())
    )
      throw new Error('Unexpected files in this agent folder. Nothing was deleted.')
    for (const name of names) unlinkSync(join(dir, name))
    unlinkSync(join(dir, 'definition.json'))
    rmdirSync(dir)
  }
}
