// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runRows } from '../../../src/main/outside/file'
import { openDb, transaction } from '../../../src/main/store/db'
import { findLaunch, linkRun, linksByCard } from '../../../src/main/store/linearSessions'
import { setNativeRef } from '../../../src/main/store/runs'
import type { Launch, ProjectLaunch } from '../../../src/shared/linear'
import { boardRun, HOME } from '../outside/builders'

let root: string
let db: DatabaseSync
const scope = { workspaceId: randomUUID(), userId: randomUUID() }
const issue = { id: randomUUID(), key: 'ENG-1' }
const request: Launch = {
  requestId: randomUUID(),
  review: { target: { ...scope, projectId: randomUUID(), issueId: issue.id }, hashes: {} },
  acceptMissing: false,
  input: { provider: 'claude', model: 'claude-opus-5-5', effort: null, fast: false, permissionProfile: 'auto', folder: HOME, text: 'Inspect this' },
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orbit-linear-links-'))
  db = openDb(join(root, 'test.db'))
})

afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it('keeps one receipt per request and per run, removed with the run', () => {
  const run = boardRun(db)
  const other = boardRun(db)
  expect(findLaunch(db, request.requestId)).toBeNull()
  linkRun(db, run, request)
  expect(() => linkRun(db, other, request)).toThrow(/unique/i)
  expect(() => linkRun(db, run, { ...request, requestId: randomUUID() })).toThrow(/unique/i)
  expect(findLaunch(db, request.requestId)).toEqual({ ...scope, issueId: issue.id, runId: run.id, startedAt: Date.parse(run.startedAt) })
  db.prepare('DELETE FROM runs WHERE id = ?').run(run.id)
  expect(db.prepare('SELECT * FROM linear_session_links').all()).toEqual([])
})

it('stores exactly one destination in a receipt and rolls back a duplicate project launch', () => {
  const run = boardRun(db)
  const projectId = randomUUID()
  const project: ProjectLaunch = {
    ...request,
    review: { target: { ...scope, projectId, kind: 'project' }, hashes: {} },
  }
  const insert = db.prepare(`INSERT INTO linear_session_links
    (run_id, request_id, workspace_id, user_id, issue_id, project_id) VALUES (?, ?, ?, ?, ?, ?)`)
  expect(() => insert.run(run.id, request.requestId, scope.workspaceId, scope.userId, issue.id, projectId)).toThrow(/check/i)
  expect(() => insert.run(run.id, request.requestId, scope.workspaceId, scope.userId, null, null)).toThrow(/check/i)
  linkRun(db, run, project)
  const receipt = { ...scope, directProjectId: projectId, runId: run.id, startedAt: Date.parse(run.startedAt) }
  expect(findLaunch(db, request.requestId)).toEqual(receipt)
  expect(linksByCard(db).get('run:' + run.id)).toEqual(receipt)
  expect(() => transaction(db, () => {
    const duplicate = boardRun(db)
    linkRun(db, duplicate, { ...request, requestId: request.requestId.toUpperCase() })
  })).toThrow(/unique/i)
  expect(db.prepare('SELECT id FROM runs').all()).toEqual([{ id: run.id }])
  expect(findLaunch(db, request.requestId.toUpperCase())).toEqual(receipt)
})

it('carries only original link metadata across a new native ref, a continuation and a key change', () => {
  const run = boardRun(db, { instruction: issue.key })
  linkRun(db, run, request)
  const link = { ...scope, issueId: issue.id, startedAt: Date.parse(run.startedAt), runId: run.id }
  expect(linksByCard(db).get('run:' + run.id)).toEqual(link)
  const nativeRef = randomUUID()
  setNativeRef(db, run.id, nativeRef)
  const renamed = { ...issue, key: 'MOVE-15' }
  const continued = boardRun(db, { instruction: renamed.key })
  setNativeRef(db, continued.id, nativeRef)
  const ordinary = boardRun(db, { instruction: renamed.key })
  const rows = runRows(db, HOME, [])
  expect(rows.find(r => r.id === continued.id)?.linear).toEqual({ ...link, issueId: renamed.id })
  expect(rows.find(r => r.id === ordinary.id)).not.toHaveProperty('linear')
  expect(db.prepare('SELECT * FROM session_tickets').all()).toEqual([])
})
