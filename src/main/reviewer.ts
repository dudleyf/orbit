import { isRecord } from '../shared/guards'
import {
  REVIEWER,
  parseAgentDefinition,
  rejectCredentials,
  unsupportedRequirements,
  type AgentDefinition,
  type TestResult,
} from '../shared/portableAgents'
import type { Housekeeper } from './housekeeping'

/** Both actions share one disclosure. Never offer it for different routes. */
export function previewModel(hk: Housekeeper | null) {
  const model = hk?.modelFor?.('test_reviewer')
  return model && model === hk?.modelFor?.('draft_reviewer') ? model : null
}

export function reviewer(raw: unknown): AgentDefinition {
  if (!isRecord(raw) || Object.keys(raw).some((k) => !['name', 'instructions', 'examples'].includes(k)))
    throw new Error('Expected reviewer name, instructions and examples.')
  const d = parseAgentDefinition({ ...REVIEWER, name: raw.name, instructions: raw.instructions, examples: raw.examples })
  if (!d.examples.length || !d.examples.every((e) => ['flag', 'no_finding'].includes(e.expect)))
    throw new Error('Include examples labeled flag or no_finding.')
  return d
}

export async function generateReviewer(hk: Housekeeper, request: unknown) {
  if (typeof request !== 'string' || !request.trim() || request.length > 4000)
    throw new Error('Describe your reviewer in up to 4,000 characters.')
  rejectCredentials(request)
  const {
    value: { scope, name, instructions, flagged, benign },
  } = await hk.run<Record<string, string>>('draft_reviewer', request)
  if (scope !== 'supported')
    throw new Error('Describe a private review when a pull request opens, without external actions or persistent memory.')
  return reviewer({
    name,
    instructions,
    examples: [
      { input: flagged, expect: 'flag' },
      { input: benign, expect: 'no_finding' },
    ],
  })
}

/** Withhold the answer key, never authorize tools, and reject incomplete batches. */
export async function testReviewer(hk: Housekeeper, raw: unknown) {
  const d = parseAgentDefinition(raw)
  if (!d.examples.length || unsupportedRequirements(d).length) throw new Error('PR review examples required.')
  const input = JSON.stringify({ instructions: d.instructions, inputs: d.examples.map((e, id) => ({ id, input: e.input })) })
  const {
    value: { results },
  } = await hk.run<{ results: (TestResult & { id: number })[] }>('test_reviewer', input)
  if (results.length !== d.examples.length) throw new Error('The model did not answer every example.')
  const byId = new Map(results.map((r) => [r.id, r]))
  return d.examples.map((_, id) => {
    const r = byId.get(id)
    if (!r || (r.actual !== 'flag' && r.actual !== 'no_finding')) throw new Error('Invalid example result.')
    return { actual: r.actual, reason: r.reason }
  })
}
