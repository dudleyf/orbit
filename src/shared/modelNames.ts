/**
 * Model names as people say them, read against Orbit's catalog: an exact id ("gpt-6.3-astra"), a label ("GPT-6.3
 * Astra", "Opus 5.5"), a family alone ("astra", "opus": its newest model), a family with its version ("astra 6.3",
 * "GPT-6.3 Astra") or a provider alone ("codex", "claude", "gemini": its newest top model, newestTopModel). The user's
 * words read this way approve a side session's model (directedChild.ts), and start_side_session reads its model
 * argument the same way, so an agent never needs the exact id.
 */
import { SOURCE_LABEL } from './commands'
import { CLAUDE_DATE, compareVersions, parseModelId } from './modelFamilies'
import { catalog, findModel, type ModelInfo, newestTopModel, providerCatalog } from './models'
import { capitalize } from './text'
import { CLI_PROVIDERS, type CliProvider, type Provider } from './types'

/** One name found in text: the model it means, or, for a version Orbit does not list or a choice it cannot make, the question to ask. */
export type ModelMention = { provider: CliProvider } & ({ model: ModelInfo; question?: never } | { model: null; question: string })

/** The words that name a provider alone: its id, its label, and what people also call it. */
const PROVIDER_WORDS: Record<string, CliProvider> = {
  ...Object.fromEntries(CLI_PROVIDERS.flatMap((p) => [[p, p], [SOURCE_LABEL[p].toLowerCase(), p]])),
  gpt: 'codex', agy: 'gemini',
}

/** Words that may lead a version, as ids and labels write them ("GPT-6.3 Astra", "Gemini 4 Hydrogen"). */
const VERSION_LEAD = new Set(['gpt', 'gemini', 'claude', 'v', 'version'])

interface Family {
  name: string
  parts: string[]
  provider: CliProvider
  /** Its startable models, in providerCatalog order: current first, newest first. */
  models: { model: ModelInfo; version: number[] }[]
}

/** Each family of the providers' own startable models, longest name first so "sol mini" wins over "sol"; kept until the catalog changes. */
let index: { all: readonly ModelInfo[]; families: Family[] } | undefined
function families(): Family[] {
  if (index?.all === catalog()) return index.families
  const byName = new Map<string, Family>()
  for (const provider of CLI_PROVIDERS) {
    for (const model of providerCatalog(provider)) {
      const parsed = !model.retired && parseModelId(provider, model.id)
      if (!parsed) continue
      const key = `${provider}:${parsed.family}`
      const family = byName.get(key) ?? { name: parsed.family, parts: parsed.family.split('-'), provider, models: [] }
      family.models.push({ model, version: parsed.version })
      byName.set(key, family)
    }
  }
  index = { all: catalog(), families: [...byName.values()].sort((a, b) => b.parts.length - a.parts.length) }
  return index.families
}

/** A version token ("6.3", "5-5", "4"), as numbers; a Claude id's date suffix is not part of it. */
const VERSION = /^\d+(?:[.-]\d+)*$/
const versionOf = (token: string) => token.replace(CLAUDE_DATE, '').split(/[.-]/).map(Number)

/** The family's model at `token`'s version, or the question to ask when it lists none; null for a bare count ("astra 2 tasks"). */
function atVersion(family: Family, token: string, written: boolean): ModelMention | null {
  const version = versionOf(token)
  const found = family.models.find((m) => compareVersions(m.version, version) === 0)
  if (found) return { provider: family.provider, model: found.model }
  if (!written && !/[.-]/.test(token)) return null
  const name = capitalize(family.name)
  return {
    provider: family.provider, model: null,
    question: `Orbit lists no ${name} ${version.join('.')}: ask the user whether ${family.models[0]!.model.label}, the newest ${name}, will do.`,
  }
}

/** "gpt 6.3" alone: the provider's one model at that version, or the question to ask. */
function atProviderVersion(provider: CliProvider, word: string, token: string): ModelMention {
  const version = versionOf(token)
  const options = families().filter((f) => f.provider === provider).flatMap((f) => f.models)
    .filter((m) => compareVersions(m.version, version) === 0).map((m) => m.model)
  if (options.length === 1) return { provider, model: options[0]! }
  return {
    provider, model: null,
    question: options.length
      ? `"${word} ${token}" could be ${options.map((m) => m.label).join(' or ')}: ask the user which one.`
      : `Orbit lists no ${SOURCE_LABEL[provider]} model at version ${token}: ask the user which model to use.`,
  }
}

/** Words without paths, links or addresses, as lowercase letter and number tokens. */
function tokens(text: string): string[] {
  return text.split(/\s+/).filter((word) => !/[/\\@]/.test(word))
    .flatMap((word) => [...word.toLowerCase().matchAll(/\p{L}+|\d+(?:[.-]\d+)*/gu)].map((m) => m[0]))
}

/** Every model name in `text`, in order. */
export function modelMentions(text: string): ModelMention[] {
  const known = families()
  const words = tokens(text)
  const found: ModelMention[] = []
  const familyAt = (i: number) => known.find((f) => f.parts.every((part, k) => words[i + k] === part))
  let i = 0
  while (i < words.length) {
    const word = words[i]!
    const provider = PROVIDER_WORDS[word]
    // "GPT-6.3 Astra", "gemini 4 hydrogen", "v6.3 astra", "6.3 astra": a version written before its family.
    const lead = VERSION_LEAD.has(word) ? 1 : 0
    const number = words[i + lead]
    if (number && VERSION.test(number) && (lead || /[.-]/.test(number))) {
      const family = familyAt(i + lead + 1)
      const mention = family ? atVersion(family, number, true) : provider && lead ? atProviderVersion(provider, word, number) : null
      if (mention) {
        found.push(mention)
        i += lead + 1 + (family?.parts.length ?? 0)
        continue
      }
    }
    // "astra", "astra 6.3", "opus v5.5"; a provider word before a family ("claude opus") is part of its name.
    const at = familyAt(i) ? i : provider && familyAt(i + 1) ? i + 1 : -1
    const family = at < 0 ? undefined : familyAt(at)
    if (family) {
      const next = at + family.parts.length
      const after = words[next] === 'v' || words[next] === 'version' ? next + 1 : next
      const token = words[after]
      const versioned = token && VERSION.test(token) ? atVersion(family, token, after !== next) : null
      found.push(versioned ?? { provider: family.provider, model: family.models[0]!.model })
      i = versioned ? after + 1 : next
      continue
    }
    // A provider word just before a version ("codex gpt-6.2 astra", "codex 6.2 astra") belongs to that name.
    const next = words[i + 1] ?? ''
    const versionNext = VERSION.test(next) || (VERSION_LEAD.has(next) && VERSION.test(words[i + 2] ?? ''))
    const top = provider && !versionNext && newestTopModel(provider)
    if (top) found.push({ provider: provider!, model: top })
    i++
  }
  return found
}

/**
 * The model `name` means on `provider` (or, with none given, on any provider, an exact id on `prefer` first): an exact
 * id, else the one model name it holds. Throws a one-sentence question or refusal when it means none.
 */
export function resolveModelName(name: string, provider?: Provider, prefer?: Provider): ModelInfo {
  const exact = findModel(name, provider ?? prefer) ?? (provider ? undefined : findModel(name))
  if (exact) return exact
  const mentions = modelMentions(name).filter((m) => !provider || m.provider === provider)
  if (mentions.length === 1) {
    const mention = mentions[0]!
    if (mention.model) return mention.model
    throw new Error(mention.question)
  }
  throw new Error(mentions.length
    ? `${name} names more than one model: pass one model id or family.`
    : `${name} is not a ${provider ? `${provider} ` : ''}model Orbit knows: pass a model id, a family such as "opus" or "astra", or a provider.`)
}
