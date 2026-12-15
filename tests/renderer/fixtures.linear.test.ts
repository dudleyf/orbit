import { expect, it } from 'vitest'
import { createFixtureBridge, sampleSeed } from '../../src/renderer/fixtures/orbit.fixture'
import type { Launch } from '../../src/shared/linear'

it('the fixture links only accepted Linear launches and reuses their receipts while keeping Home separate', async () => {
  const linear = sampleSeed().linear!
  const issue = linear.issues[0]
  const target = { ...linear.catalog.scope, projectId: issue.projectId, issueId: issue.id }
  linear.details[0].missing = ['Comments']
  const bridge = createFixtureBridge({ linear })
  const result = await bridge.linear.preview(target)
  if (result.kind !== 'ok') throw new Error(result.message)
  const { review, body } = result.value
  const request: Launch = {
    review, requestId: 'abcdef00-0000-4000-8000-000000000005', acceptMissing: true,
    input: { provider: 'claude', model: 'claude-opus-5-5', effort: null, fast: false, permissionProfile: 'auto', folder: '/work', text: 'Inspect ' + issue.key },
  }
  const stale = { ...review, hashes: {} }
  expect(await bridge.linear.start({ ...request, review: stale })).toMatchObject({ kind: 'ok', value: { kind: 'changed' } })
  expect(await bridge.linear.start({ ...request, acceptMissing: false })).toMatchObject({ kind: 'ok', value: { kind: 'partial' } })
  expect(await bridge.sessions.list()).toEqual([])
  const [first, replay] = await Promise.all([
    bridge.linear.start(request), bridge.linear.start({ ...request, requestId: request.requestId.toUpperCase() }),
  ])
  expect(replay).toEqual(first)
  const linked = await bridge.sessions.list()
  expect(linked).toMatchObject([{
    title: request.input.text, firstMessage: request.input.text,
    linear: { ...linear.catalog.scope, issueId: issue.id, startedAt: expect.any(Number) },
  }])
  expect(first).toEqual({ kind: 'ok', value: { kind: 'created', runId: linked[0].id } })
  const view = await bridge.sessions.thread({ type: 'run', id: linked[0].id })
  expect(view.thread?.items).toMatchObject([{ kind: 'user', text: request.input.text + '\n\n' + body }])
  const another = { ...review, target: { ...target, issueId: linear.issues[1].id } }
  expect(await bridge.linear.start({ ...request, review: another })).toMatchObject({ kind: 'denied' })
  const home = await bridge.sessions.start(request.input)
  expect((await bridge.sessions.list()).find(r => r.id === home.id)).not.toHaveProperty('linear')
})
