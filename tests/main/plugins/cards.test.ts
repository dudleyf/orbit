// @vitest-environment node
import { expect, it } from 'vitest'
import { projectCards, publicRef } from '../../../src/main/plugins/cards'
import type { OutsideRow } from '../../../src/shared/types'

const identity = { workspaceId:'w', userId:'u', workspaceSlug:'demo' }
const now = Date.now()
const row = (id: string, parentId: string | null) => ({
  cardKey: 'codex:' + id, id, parentId, kind:'run', provider:'codex', firstMessage:'secret prompt',
  needsYou: !!parentId, title:'A visible title', lastActivityAt:new Date(parentId ? now : 0).toISOString(),
  step: {tool: {name:'Shell', summary:'git status', raw:'hidden bytes'}},
}) as unknown as OutsideRow
it('keeps aged roots, opens the waiting child and limits fields to displayed data', () => {
  const parent = row('private-parent', null)
  const child = row('private-child', parent.id)
  const { snapshot, targets } = projectCards('source', identity, [parent,child], 8, new Set(), now)
  expect(snapshot.families).toHaveLength(1)
  const family = snapshot.families[0]!
  expect(family.activity).toBe('waiting')
  expect(targets.get(family.openTarget)?.session.id).toBe(child.id)
  expect(family.members[0]?.summary).toBe('git status')
  expect(family.root).not.toBe(publicRef('other', parent.cardKey))
  expect(JSON.stringify(snapshot)).not.toMatch(/secret prompt|private-parent|private-child|hidden bytes/)
})

const clock = Date.parse('2026-12-16T12:00:00Z')
const at = (seconds: number) => new Date(clock - seconds * 1000).toISOString()
const snapshot = (...rows: OutsideRow[]) => projectCards('source', identity, rows, 9, new Set(), clock)

it('keeps only the displayed title and live step, including a fallback title displayed by Home', () => {
  const root = row('root', null)
  Object.assign(root, {
    title: null, firstMessage: 'Visible first line', recordActivityAt: at(12),
    lastTurn: 'in_progress', processRunning: true, extraFolders: ['~/docs'], folder: '~/repo',
    step: { tool: { name: 'exec_command', summary: 'git status', raw: 'secret' }, text: 'secret', thought: 'secret', startedAt: at(70) },
    git: { branch: 'topic', state: 'uncommitted', changed: 2, raw: 'secret' },
    worktree: { name: 'topic', path: '~/repo', raw: 'secret' },
    cost: { usd: 2, partial: false, unpriced: [], raw: 'secret' },
    checks: [{ id: 'secret', text: 'Inspect files' }], shift: { label: 'Shift', shiftRunId: 'secret', role: 'worker' },
    tickets: [{ id: 'ENG-42', title: 'Follow up', status: 'Done', raw: 'secret' }],
    approvalToken: 'secret', transcript: 'secret',
  })
  const result = snapshot(root).snapshot
  expect(result.families[0]).toMatchObject({
    activity: 'working', stepLine: 'Ran git status', turnStartedAt: at(70), activeAt: Date.parse(at(12)),
    evidence: { titleFromInstruction: true },
    members: [{
      title: 'Visible first line', folders: { label: 'repo +1', title: '~/repo\n~/docs' },
      git: { label: '2 uncommitted', tooltip: '2 files changed, not committed' }, shift: 'Shift',
      checks: { pending: ['Inspect files'] }, created: [{ relation: 'created', key: 'ENG-42', status: 'Done' }],
    }],
  })
  expect(JSON.stringify(result)).not.toContain('secret')
})

it('recomputes side-session priority, activity, live jobs and family costs without Home', () => {
  const root = row('root', null)
  const newer = row('newer', root.id)
  const older = row('older', root.id)
  Object.assign(newer, { recordActivityAt: at(1), waitingReason: 'text', cost: { usd: 2, unpriced: [], partial: false } })
  Object.assign(older, { recordActivityAt: at(2), title: 'Review', waitingReason: 'approval', cost: { usd: 1, unpriced: [], partial: true } })
  const first = snapshot(root, older, newer).snapshot.families[0]!
  expect(first.members.map(m => m.ref)).toEqual([root, newer, older].map(r => publicRef('source', r.cardKey)))
  expect(first).toMatchObject({
    openTarget: first.members[2]!.ref, openLabel: 'Open Review', waitingLabel: 'Approval',
    costLines: ['$3.00 at API prices so far, side sessions included'],
  })
  older.needsYou = newer.needsYou = false
  older.jobs = [
    { id: 'secret', kind: 'loop', name: 'expired', until: at(1), startedAt: at(10), activity: null },
    { id: 'secret', kind: 'agent', name: 'Checking', startedAt: at(5), activity: null },
  ]
  const next = snapshot(root, older, newer).snapshot.families[0]!
  expect(next).toMatchObject({ openTarget: first.root, activity: 'working', background: 1, jobNames: 'Checking' })
  expect(JSON.stringify(next)).not.toMatch(/expired|secret|approval/)
})

it('resolves provisional refs even after an offline merge and keeps one earlier family per native key', () => {
  const a = row('a', null)
  const b = row('b', null)
  a.cardKey = 'run:a'
  b.cardKey = 'run:b'
  const prior = snapshot(a, b).snapshot.families.map(f => f.root)
  a.cardKey = b.cardKey = 'codex:merged'
  const merged = snapshot(a, b)
  expect(merged.snapshot.families).toHaveLength(1)
  const family = merged.snapshot.families[0]!
  expect(family.activity).toBe('earlier')
  expect(family.members[0]!.aliases).toEqual(prior)
  for (const ref of prior) expect(merged.targets.get(ref)).toBe(merged.targets.get(family.root))
  expect(merged.targets.has(publicRef('other', 'run:a'))).toBe(false)
})
