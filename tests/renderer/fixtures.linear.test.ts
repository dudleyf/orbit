import { expect, it } from 'vitest'
import { createFixtureBridge, sampleSeed, withLinearPreview } from '../../src/renderer/fixtures/orbit.fixture'
import type { Launch, ProjectLaunch } from '../../src/shared/linear'
import { DEFAULT_MODEL } from '../../src/shared/models'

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

it('the fixture launches Codex with the complete project reference and prevents a mixed receipt replay', async () => {
  const linear = sampleSeed().linear!
  const project = linear.catalog.projects[0]
  const target = { ...linear.catalog.scope, projectId: project.id }
  const bridge = createFixtureBridge({ linear })
  const result = await bridge.linear.projectPreview(target)
  if (result.kind !== 'ok') throw new Error(result.message)
  const { body, review } = result.value
  expect(body).toContain(project.name)
  expect(body).toMatch(/\n- ENG-8 [^\n]+\n  - ENG-9 [^\n]+\n  - ENG-10 /)
  const request: ProjectLaunch = {
    review, requestId: 'abcdef00-0000-4000-8000-000000000006', acceptMissing: false,
    input: { provider: 'codex', model: DEFAULT_MODEL.codex.model, effort: null, fast: false, permissionProfile: 'auto', folder: '/work', text: 'Review project' },
  }
  const badInputs: Partial<ProjectLaunch['input']>[] = [
    { model: 'openrouter/auto' }, { model: 'openrouter/auto-code' }, { model: 'unknown-model' },
    { permissionProfile: 'unknown' as ProjectLaunch['input']['permissionProfile'] },
  ]
  for (const input of badInputs) {
    await expect(bridge.linear.startProject({ ...request, input: { ...request.input, ...input } })).rejects.toThrow()
  }
  const stale = { ...review, hashes: { ...review.hashes, issues: '0'.repeat(64) } }
  expect(await bridge.linear.startProject({ ...request, review: stale })).toMatchObject({
    kind: 'ok', value: { kind: 'changed', sections: ['issues'] },
  })
  expect(await bridge.sessions.list()).toEqual([])
  const [created, replay] = await Promise.all([
    bridge.linear.startProject(request), bridge.linear.startProject({ ...request, requestId: request.requestId.toUpperCase() }),
  ])
  expect(replay).toEqual(created)
  for (const input of badInputs) {
    await expect(bridge.linear.startProject({ ...request, input: { ...request.input, ...input } })).rejects.toThrow()
  }
  const runs = await bridge.sessions.list()
  expect(runs).toMatchObject([{ provider: 'codex', firstMessage: request.input.text, linear: { directProjectId: project.id } }])
  expect(created).toEqual({ kind: 'ok', value: { kind: 'created', runId: runs[0].id } })
  const view = await bridge.sessions.thread({ type: 'run', id: runs[0].id })
  expect(view.thread?.items).toMatchObject([{ kind: 'user', text: request.input.text + '\n\n' + body }])
  const issue = await bridge.linear.preview({ ...target, issueId: linear.issues[0].id })
  if (issue.kind !== 'ok') throw new Error(issue.message)
  expect(await bridge.linear.start({ ...request, review: issue.value.review })).toMatchObject({ kind: 'denied' })
})

it('the live preview seeds a quiet pin, a direct worker, and a waiting issue in an automatic project', () => {
  const seed = withLinearPreview(sampleSeed(), 'live')
  const { catalog, issues } = seed.linear!
  const { workspaceId, userId } = catalog.scope
  const prefs = JSON.parse(seed.settings![`linear.${workspaceId}.${userId}.stack`]!)
  const [reporting, quiet, auto] = catalog.projects
  expect(prefs).toMatchObject({ pins: [reporting.id, quiet.id], includeActive: true })
  expect(seed.outside).toEqual(expect.arrayContaining([
    expect.objectContaining({ processRunning: true, linear: expect.objectContaining({ directProjectId: reporting.id }) }),
    expect.objectContaining({ needsYou: true, linear: expect.objectContaining({
      issueId: issues.find(issue => issue.projectId === auto.id)?.id,
    }) }),
  ]))
})
