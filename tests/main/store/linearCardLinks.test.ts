// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { boardLayout, setPinned } from '../../../src/main/store/board'
import { openDb } from '../../../src/main/store/db'
import { upsertExternalSession } from '../../../src/main/store/external'
import { cardLinks, saveCardLinks } from '../../../src/main/store/linearCardLinks'
import { findLaunch, linkRun } from '../../../src/main/store/linearSessions'
import { setNativeRef } from '../../../src/main/store/runs'
import type { Launch, ProjectLaunch } from '../../../src/shared/linear'
import type { LinkEdit } from '../../../src/shared/linearLinks'
import { boardRun, HOME, NOW, outsideSession } from '../outside/builders'

let root: string
let db: DatabaseSync
const scope = { workspaceId: randomUUID(), userId: randomUUID() }
const other = { ...scope, userId: randomUUID() }
const originalId = randomUUID()
const request: Launch = {
  requestId: randomUUID(),
  review: { target: { ...scope, projectId: randomUUID(), issueId: originalId }, hashes: {} },
  acceptMissing: false,
  input: { provider: 'codex', model: 'placeholder-model', effort: null, fast: false, permissionProfile: 'auto', folder: HOME, text: 'Inspect this' },
}
const projectRequest: ProjectLaunch = {
  ...request,
  requestId: randomUUID(),
  review: { target: { ...scope, projectId: randomUUID(), kind: 'project' }, hashes: {} },
}
const edit = (cardKey: string, changes: Partial<LinkEdit> = {}): LinkEdit => ({
  cardKey, expectedRevision: 0, primary: randomUUID(), related: [], source: 'manual', ...changes,
})

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orbit-linear-card-links-'))
  db = openDb(join(root, 'test.db'))
})

function reopen() {
  db.close()
  db = openDb(join(root, 'test.db'))
}

afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it('projects an existing launch without rewriting it, then retains a correction and its original order across restarts', () => {
  const run = boardRun(db, { provider: 'codex' })
  const key = 'run:' + run.id
  linkRun(db, run, request)
  db.exec('DROP TABLE IF EXISTS linear_card_links')
  reopen()
  const startedAt = Date.parse(run.startedAt)
  expect(cardLinks(db, scope).entries[key]).toEqual({ primary: originalId, related: [], source: 'launch', startedAt, revision: 0, launchRunId: run.id })
  expect(() => saveCardLinks(db, scope, edit(key, { source: 'title' }))).toThrow()
  expect(() => saveCardLinks(db, scope, edit(key))).toThrow(/changed/)
  const correction = edit(key, { expectedLaunchRunId: run.id, related: [originalId, randomUUID()] })
  const book = saveCardLinks(db, scope, correction)
  expect(book.entries[key]).toEqual({ primary: correction.primary, related: correction.related, source: 'manual', startedAt, revision: 1 })
  reopen()
  expect(cardLinks(db, scope)).toEqual(book)
  expect(findLaunch(db, request.requestId)?.issueId).toBe(originalId)
})

it('keeps an unlink through a native ID, a duplicate callback, a continuation and a launch retry', () => {
  const run = boardRun(db, { provider: 'codex' })
  linkRun(db, run, request)
  const key = 'run:' + run.id
  saveCardLinks(db, scope, edit(key, { primary: null, expectedLaunchRunId: run.id }))
  const ref = randomUUID()
  const nativeKey = 'codex:' + ref
  expect(setNativeRef(db, run.id, ref)).toBe(true)
  expect(setNativeRef(db, run.id, ref)).toBe(false)
  const continuation = boardRun(db, { provider: 'codex' })
  setNativeRef(db, continuation.id, ref)
  expect(() => linkRun(db, continuation, request)).toThrow(/unique/i)
  reopen()
  expect(findLaunch(db, request.requestId)?.issueId).toBe(originalId)
  expect(cardLinks(db, scope).entries[nativeKey].primary).toBeNull()
  expect(cardLinks(db, scope).blocked).toContain(nativeKey)
  expect(cardLinks(db, scope).blocked).not.toContain(key)
  expect(() => saveCardLinks(db, scope, edit(key))).toThrow()
  expect(() => saveCardLinks(db, scope, edit(nativeKey, { source: 'branch', expectedRevision: 1 }))).toThrow()
  expect(saveCardLinks(db, scope, edit(nativeKey, { expectedRevision: 1 })).entries[nativeKey].revision).toBe(2)
})

it('does not revive the original launch when a continuation starts fresh on another native ID', () => {
  const run = boardRun(db, { provider: 'codex' })
  const continuation = boardRun(db, { provider: 'codex' })
  linkRun(db, run, request)
  const first = randomUUID()
  setNativeRef(db, run.id, first)
  setNativeRef(db, continuation.id, first)
  saveCardLinks(db, scope, edit('codex:' + first, { primary: null, expectedLaunchRunId: run.id }))
  const fresh = randomUUID()
  setNativeRef(db, continuation.id, fresh)
  const { entries } = cardLinks(db, scope)
  expect(entries['codex:' + first].primary).toBeNull()
  expect(entries['codex:' + fresh].primary).toBeNull()
})

it('rolls a project edit and the native ID back with a failed board move', () => {
  const run = boardRun(db, { provider: 'codex' })
  const key = 'run:' + run.id
  const project = { primary: null, directProjectId: randomUUID(), related: [originalId] }
  const book = saveCardLinks(db, scope, edit(key, project))
  expect(book.entries[key]).toMatchObject(project)
  setPinned(db, key, true)
  db.exec("CREATE TRIGGER fail_move BEFORE DELETE ON board_cards BEGIN SELECT raise(ABORT, 'failed move'); END")
  expect(() => setNativeRef(db, run.id, randomUUID())).toThrow('failed move')
  expect(boardLayout(db).pinned).toEqual([key])
  expect(cardLinks(db, scope)).toEqual(book)
  expect(saveCardLinks(db, scope, edit(key, { expectedRevision: 1 })).entries[key].revision).toBe(2)
})

it('upgrades manual-only project links without losing decisions and retains inferred projects across restarts', () => {
  const directProjectId = randomUUID()
  const previous = 'run:' + boardRun(db).id
  const key = 'run:' + boardRun(db).id
  const cleared = 'run:' + boardRun(db).id
  db.exec(`
    DROP TABLE linear_card_links;
    CREATE TABLE linear_card_links (
      card_key TEXT NOT NULL, workspace_id TEXT NOT NULL, user_id TEXT NOT NULL,
      primary_id TEXT, project_id TEXT, related_ids TEXT NOT NULL, source TEXT NOT NULL,
      started_at INTEGER NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY (card_key, workspace_id, user_id),
      CHECK (source = 'manual' OR primary_id IS NOT NULL)
    );
  `)
  const before = saveCardLinks(db, scope, [edit(previous, { primary: null, directProjectId, related: [originalId] }),
    edit(cleared, { primary: null })])
  reopen()
  expect(cardLinks(db, scope)).toEqual(before)
  const inferred = edit(key, { primary: null, directProjectId, source: 'title', candidate: { key: 'P-ENG-1', scoped: false } })
  const saved = saveCardLinks(db, scope, inferred)
  expect(saved.entries[key]).toMatchObject({ primary: null, directProjectId, source: 'title', revision: 1 })
  reopen()
  expect(cardLinks(db, scope)).toEqual(saved)
  expect(() => saveCardLinks(db, other, inferred)).toThrow(/automatically/)
  saveCardLinks(db, scope, edit(key, { primary: null, expectedRevision: 1 }))
  reopen()
  expect(cardLinks(db, scope).entries[key]).toMatchObject({ primary: null, source: 'manual', revision: 2 })
  expect(() => saveCardLinks(db, scope, { ...inferred, expectedRevision: 2 })).toThrow()
})

it('only allows related issues on a direct project chosen manually and requires evidence for inference', () => {
  const key = 'run:' + boardRun(db).id
  const id = randomUUID()
  const directProjectId = randomUUID()
  const project = { primary: null, directProjectId, related: [id] }
  const invalid: Partial<LinkEdit>[] = [
    { directProjectId },
    { ...project, source: 'title', related: [] },
    { ...project, directProjectId: 'P-10' },
    { ...project, related: [id, id.toUpperCase()] },
    { ...project, related: [directProjectId] },
  ]
  for (const bad of invalid) expect(() => saveCardLinks(db, scope, edit(key, bad))).toThrow()
  expect(cardLinks(db, scope).blocked).toEqual([])
  const book = saveCardLinks(db, scope, edit(key, { ...project, directProjectId: directProjectId.toUpperCase() }))
  expect(book.entries[key]).toMatchObject({ ...project, revision: 1 })
  expect(() => saveCardLinks(db, scope, edit(key, { primary: null }))).toThrow(/changed/)
  const issue = saveCardLinks(db, scope, edit(key, { primary: id, expectedRevision: 1 }))
  expect(issue.entries[key]).toMatchObject({ primary: id, related: [], revision: 2 })
  expect(cardLinks(db, scope).entries[key]).not.toHaveProperty('directProjectId')
  const unlinked = saveCardLinks(db, scope, edit(key, { primary: null, expectedRevision: 2 }))
  expect(unlinked.entries[key]).toMatchObject({ primary: null, related: [], revision: 3 })
  expect(unlinked.blocked).toContain(key)
})

it('checks destination rules for edits stored directly in SQLite', () => {
  const key = 'run:' + boardRun(db).id
  const insert = db.prepare(`INSERT INTO linear_card_links
    (card_key, workspace_id, user_id, primary_id, project_id, related_ids, source, started_at, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`)
  const id = randomUUID()
  const projectId = randomUUID()
  const insertEdit = (primary: string | null, direct: string | null, related: string[], source: string) =>
    insert.run(key, scope.workspaceId, scope.userId, primary, direct, JSON.stringify(related), source, NOW)
  expect(() => insertEdit(id, projectId, [], 'manual')).toThrow(/check/i)
  expect(() => insertEdit(null, projectId, [], 'branch')).toThrow(/check/i)
  expect(() => insertEdit(null, null, [id], 'manual')).toThrow(/check/i)
  insertEdit(null, projectId, [id], 'manual')
  expect(cardLinks(db, scope).entries[key]).toMatchObject({ primary: null, directProjectId: projectId, related: [id] })
})

it('accepts only distinct UUIDs with one primary or a complete manual unlink', () => {
  const key = 'run:' + boardRun(db).id
  const id = randomUUID()
  const invalid: Partial<LinkEdit>[] = [
    { primary: id, related: [id.toUpperCase()] }, { related: [id, id] }, { primary: null, related: [id] },
    { primary: 'ENG-10' }, { related: ['invalid'] }, { primary: null, source: 'message' }, { related: [id], source: 'worktree' },
  ]
  for (const bad of invalid) expect(() => saveCardLinks(db, scope, edit(key, bad))).toThrow()
  expect(cardLinks(db, scope).blocked).toEqual([])
})

it('commits a batch once, rejecting stale revisions and repeated keys without partial writes', () => {
  const a = edit('run:' + boardRun(db).id, { source: 'title' })
  const b = edit('run:' + boardRun(db).id, { source: 'worktree' })
  expect(() => saveCardLinks(db, scope, [a, { ...a, expectedRevision: 1 }])).toThrow()
  expect(cardLinks(db, scope).entries).toEqual({})
  const book = saveCardLinks(db, scope, [a, b])
  expect(book.entries[a.cardKey]).toMatchObject({ primary: a.primary, source: 'title', revision: 1 })
  expect(book.entries[b.cardKey]).toMatchObject({ primary: b.primary, source: 'worktree', revision: 1 })
  expect(() => saveCardLinks(db, scope, { ...a, expectedRevision: 1 })).toThrow()
  const staleEdit = edit(b.cardKey)
  expect(() => saveCardLinks(db, scope, staleEdit)).toThrow()
  expect(() => saveCardLinks(db, scope, [edit(a.cardKey, { expectedRevision: 1 }), staleEdit])).toThrow()
  expect(cardLinks(db, scope)).toEqual(book)
})

it('requires a manual choice for another account or workspace and returns only its own issues', () => {
  const launch = boardRun(db)
  linkRun(db, launch, request)
  const a = 'run:' + launch.id
  const b = 'run:' + boardRun(db).id
  const first = saveCardLinks(db, scope, edit(b))
  for (const account of [other, { ...scope, workspaceId: randomUUID() }]) {
    expect(cardLinks(db, account)).toEqual({ entries: {}, blocked: expect.arrayContaining([a, b]) })
    for (const key of [a, b]) expect(() => saveCardLinks(db, account, edit(key, { source: 'message' }))).toThrow()
    const manual = edit(a)
    expect(saveCardLinks(db, account, manual).entries[a].primary).toBe(manual.primary)
  }
  expect(cardLinks(db, scope).entries).toEqual(first.entries)
})

it('keeps both launch scopes if native identities converge and lets a launch supersede inference', () => {
  const run = boardRun(db, { provider: 'codex' })
  const second = boardRun(db, { provider: 'codex' })
  const ref = randomUUID()
  const key = 'codex:' + ref
  upsertExternalSession(db, outsideSession({ provider: 'codex', nativeRef: ref }))
  saveCardLinks(db, scope, edit(key, { source: 'message' }))
  linkRun(db, run, request)
  const issueId = randomUUID()
  linkRun(db, second, { ...request, requestId: randomUUID(), review: { ...request.review, target: { ...request.review.target, ...other, issueId } } })
  setNativeRef(db, second.id, ref)
  expect(cardLinks(db, scope).entries[key].source).toBe('message')
  setNativeRef(db, run.id, ref)
  expect(cardLinks(db, scope).entries[key]).toMatchObject({ primary: originalId, source: 'launch' })
  expect(cardLinks(db, other).entries[key]).toMatchObject({ primary: issueId, source: 'launch' })
})

it('never reuses an inferred revision after a launch supersedes it and a user corrects the launch', () => {
  const run = boardRun(db, { provider: 'codex' })
  const ref = randomUUID()
  const key = 'codex:' + ref
  upsertExternalSession(db, outsideSession({ provider: 'codex', nativeRef: ref, startedAt: NOW }))
  const inferred = saveCardLinks(db, scope, edit(key, { source: 'title' })).entries[key]
  const stale = edit(key, { expectedRevision: inferred.revision })
  linkRun(db, run, request)
  setNativeRef(db, run.id, ref)
  reopen()
  const launch = cardLinks(db, scope).entries[key]
  const correction = edit(key, { expectedRevision: launch.revision, expectedLaunchRunId: run.id })
  const corrected = saveCardLinks(db, scope, correction).entries[key]
  reopen()
  expect(() => saveCardLinks(db, scope, stale)).toThrow(/changed/)
  expect(launch).toMatchObject({ primary: originalId, source: 'launch', startedAt: Date.parse(run.startedAt) })
  expect(launch.revision).toBeGreaterThan(inferred.revision)
  expect(corrected.revision).toBeGreaterThan(launch.revision)
  expect(cardLinks(db, scope).entries[key]).toEqual(corrected)
})

function convergeLaunches(ref: string, firstRequest: Launch | ProjectLaunch = request) {
  const first = boardRun(db, { provider: 'codex' })
  const second = boardRun(db, { provider: 'codex' })
  const secondId = randomUUID()
  db.prepare('UPDATE runs SET started_at = ? WHERE id = ?').run(NOW + 1, first.id)
  db.prepare('UPDATE runs SET started_at = ? WHERE id = ?').run(NOW + 2, second.id)
  linkRun(db, first, firstRequest)
  linkRun(db, second, { ...request, requestId: randomUUID(), review: { ...request.review, target: { ...request.review.target, issueId: secondId } } })
  setNativeRef(db, second.id, ref)
  setNativeRef(db, first.id, ref)
  return { first, second, secondId }
}

it('rejects a stale unlink after untouched launches converge and the winning receipt leaves', () => {
  const ref = randomUUID()
  const key = 'codex:' + ref
  const { first, second, secondId } = convergeLaunches(ref)
  const shared = cardLinks(db, scope).entries[key]
  expect(shared.primary).toBe(originalId)
  const unlink = edit(key, { primary: null, expectedRevision: shared.revision, expectedLaunchRunId: first.id })
  setNativeRef(db, first.id, randomUUID())
  reopen()
  expect(() => saveCardLinks(db, scope, unlink)).toThrow(/changed/)
  expect(cardLinks(db, scope).entries[key]).toMatchObject({ primary: secondId, launchRunId: second.id })
  expect(saveCardLinks(db, scope, { ...unlink, expectedLaunchRunId: second.id }).entries[key].primary).toBeNull()
})

it.each(['issue', 'project'])('uses each card’s remaining receipts when the first launch targets a different %s', kind => {
  const ref = randomUUID()
  const key = 'codex:' + ref
  upsertExternalSession(db, outsideSession({ provider: 'codex', nativeRef: ref, startedAt: NOW }))
  const inferred = saveCardLinks(db, scope, edit(key, { source: 'message' })).entries[key]
  const { first, second, secondId } = convergeLaunches(ref, kind === 'project' ? projectRequest : request)
  const destination = kind === 'project'
    ? { primary: null, directProjectId: projectRequest.review.target.projectId }
    : { primary: originalId }
  const shared = cardLinks(db, scope).entries[key]
  expect(shared).toMatchObject(destination)
  const fresh = randomUUID()
  setNativeRef(db, first.id, fresh)
  reopen()
  const { entries } = cardLinks(db, scope)
  expect(entries['codex:' + fresh]).toMatchObject({ ...destination, source: 'launch', startedAt: NOW + 1 })
  expect(entries[key]).toMatchObject({ primary: secondId, source: 'launch', startedAt: NOW + 2 })
  expect(entries[key].revision).toBeGreaterThan(shared.revision)
  expect(() => saveCardLinks(db, scope, edit(key, { expectedRevision: shared.revision, expectedLaunchRunId: second.id }))).toThrow(/changed/)
  setNativeRef(db, second.id, randomUUID())
  const outside = cardLinks(db, scope).entries[key]
  expect(outside).toMatchObject({ primary: inferred.primary, source: 'message', startedAt: NOW })
  expect(outside.revision).toBeGreaterThan(entries[key].revision)
})

it.each([true, false])('keeps an unlink on both the outside root and the run starting fresh (manual on run %s)', manualOnRun => {
  const run = boardRun(db, { provider: 'codex' })
  const ref = randomUUID()
  const key = 'codex:' + ref
  upsertExternalSession(db, outsideSession({ provider: 'codex', nativeRef: ref, startedAt: NOW }))
  const from = 'run:' + run.id
  const manual = edit(manualOnRun ? from : key, { primary: null })
  const automatic = edit(manualOnRun ? key : from, { source: 'title' })
  saveCardLinks(db, scope, [manual, automatic])
  setNativeRef(db, run.id, ref)
  const entry = cardLinks(db, scope).entries[key]
  expect(entry).toMatchObject({ primary: null, source: 'manual' })
  if (manualOnRun) expect(() => saveCardLinks(db, scope, edit(key, { expectedRevision: 1 }))).toThrow()
  const changed = randomUUID()
  setNativeRef(db, run.id, changed)
  const book = cardLinks(db, scope)
  const rediscovered = edit(key, { source: 'title', expectedRevision: book.entries[key]?.revision ?? 0 })
  expect(() => saveCardLinks(db, scope, rediscovered)).toThrow(/automatically/)
  expect(book.entries).toEqual({ [key]: entry, ['codex:' + changed]: entry })
  expect(book.blocked).toContain(key)
})

it('removes the old entry after a fresh start leaves no root behind', () => {
  const run = boardRun(db, { provider: 'codex' })
  const ref = randomUUID()
  setNativeRef(db, run.id, ref)
  const key = 'codex:' + ref
  const entry = saveCardLinks(db, scope, edit(key, { primary: null })).entries[key]
  const fresh = randomUUID()
  setNativeRef(db, run.id, fresh)
  const newKey = 'codex:' + fresh
  expect(cardLinks(db, scope)).toEqual({ entries: { [newKey]: entry }, blocked: [newKey] })
})

it('uses a tracked outside root’s start time and rejects unknown, dismissed, group and child cards', () => {
  const session = outsideSession({ startedAt: NOW })
  upsertExternalSession(db, session)
  const key = 'claude:' + session.nativeRef
  expect(saveCardLinks(db, scope, edit(key, { source: 'branch' })).entries[key].startedAt).toBe(NOW)
  const child = outsideSession({ parentRef: session.nativeRef })
  upsertExternalSession(db, child)
  const dismissed = outsideSession()
  upsertExternalSession(db, dismissed)
  db.prepare("UPDATE external_sessions SET state = 'dismissed' WHERE native_ref = ?").run(dismissed.nativeRef)
  const nested = boardRun(db)
  db.prepare('UPDATE runs SET parent_ref = ? WHERE id = ?').run(key, nested.id)
  for (const card of ['codex:missing', 'run:missing', 'group:one', 'claude:' + dismissed.nativeRef, 'claude:' + child.nativeRef, 'run:' + nested.id]) {
    expect(() => saveCardLinks(db, scope, edit(card, { source: 'title' }))).toThrow()
    expect(() => saveCardLinks(db, scope, edit(card))).toThrow()
  }
})
