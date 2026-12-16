import { describe, expect, it } from 'vitest'
import { launchEntry, linkCandidates } from '../../src/shared/linearLinks'
import type { LinearTicket } from '../../src/shared/tickets'
import type { OutsideRow } from '../../src/shared/types'
import { outsideRow } from '../renderer/helpers'

const match = (over: Partial<OutsideRow>, slug: string | null = 'acme') =>
  linkCandidates([outsideRow({ id: 'root', ...over })], slug).get('claude:root')!
const worktree = { name: 'reports', path: '~/trees/reports' }
const git = { branch: 'codex/eng-10-reports', head: 'abc', base: 'main', changed: 0, ahead: 1, state: 'clean', gone: false } as const
const ticket: LinearTicket = { id: 'ENG-20', title: 'Export', description: null, url: null, status: null, statusType: null, updatedAt: null }
const url = 'https://linear.app/acme/issue/eng-10/reports-eng-99?ref=ENG-12'
const empty = { automatic: null, suggestions: [] }

it('projects receipts as an issue primary or a direct project', () => {
  const link = { workspaceId: 'workspace', userId: 'user', runId: 'run', startedAt: 100 }
  const entry = { related: [], source: 'launch', startedAt: 100, revision: 2, launchRunId: 'run' }
  expect(launchEntry({ ...link, issueId: 'issue' }, 2)).toEqual({ ...entry, primary: 'issue' })
  expect(launchEntry({ ...link, directProjectId: 'project' }, 2)).toEqual({ ...entry, primary: null, directProjectId: 'project' })
})

describe('local Linear link candidates', () => {
  it('uses a real title first and keeps lower evidence as suggestions', () => {
    expect(match({ title: 'ENG-10 Weekly reports' }).automatic?.key).toBe('ENG-10')
    expect(match({ title: 'Fix reports (eng-100)', firstMessage: 'fix ENG-10', tickets: [ticket] })).toEqual({
      automatic: { key: 'ENG-100', source: 'title', scoped: false },
      suggestions: [{ key: 'ENG-10', source: 'message', scoped: false }, { key: 'ENG-20', source: 'created', scoped: false }],
    })
  })

  it('stops at ambiguity in the strongest source without falling back to a weaker one', () => {
    expect(match({ title: 'ENG-10 and ENG-12', firstMessage: 'fix ENG-10' }).automatic).toBeNull()
    const result = match({ firstMessage: 'Fix ENG-10 and ENG-100', worktree, git })
    expect(result.automatic).toBeNull()
    expect(result.suggestions.map(s => s.key)).toEqual(['ENG-10', 'ENG-100'])
  })

  it('treats a copied instruction and passing mentions as suggestions', () => {
    expect(match({ instructionTitle: true, title: 'Use ENG-10 as an example',
      firstMessage: 'Use ENG-10 as an example' }).automatic).toBeNull()
    const firstMessage = 'Use ENG-10 as an example'
    expect(match({ title: firstMessage, firstMessage })).toEqual({
      automatic: null, suggestions: [{ key: 'ENG-10', source: 'message', scoped: false }],
    })
  })

  it('accepts a leading key or a direct request', () => {
    expect(match({ firstMessage: 'Work on eng-10' }).automatic?.key).toBe('ENG-10')
    for (const firstMessage of ['ENG-10 Weekly reports', 'Implement ENG-10', 'Please fix ENG-10.', 'Review eng-10']) {
      expect(match({ firstMessage }).automatic).toEqual({ key: 'ENG-10', source: 'message', scoped: false })
    }
  })

  it('matches one whole pinned project key only in an independent title and keeps issue titles more specific', () => {
    const project = { key: 'P-ENG-10', id: 'project', name: 'Reports' }
    const fromTitle = (title: string, over: Partial<OutsideRow> = {}) =>
      linkCandidates([outsideRow({ id: 'one', title, ...over })], 'acme', [project]).get('claude:one')!
    expect(fromTitle('P-ENG-10 Reports (p-eng-10)')).toMatchObject({ project, automatic: null, suggestions: [] })
    expect(fromTitle('ENG-12 for P-ENG-10').automatic?.key).toBe('ENG-12')
    expect(fromTitle('P-ENG-10 and P-OPS-2')).toEqual(empty)
    expect(fromTitle('P-ENG-10', { instructionTitle: true })).toEqual(empty)
    expect(fromTitle('P-ENG-10', { firstMessage: 'P-ENG-10' })).toEqual(empty)
    for (const title of ['P-ENG-100', 'P-ENG-10a', 'P-OPS-ENG-10', 'https://example.org/P-ENG-10',
      '[P-ENG-10](https://linear.app/other/project/reports)', 'Reports #10']) {
      expect(fromTitle(title)).toEqual(empty)
    }
  })

  it('never treats project keys, bare numbers or partial identifiers as issues', () => {
    expect(match({ title: 'P-ENG-10 P-123 #10 ENG-10beta 1ENG-10', firstMessage: 'fix p-eng-10' })).toEqual(empty)
    expect(match({ title: 'P-OPS-ENG-10 p-2-ops-eng-10', firstMessage: 'fix P-OPS-ENG-10' })).toEqual(empty)
    expect(match({ title: 'ENG-12 for P-OPS-ENG-10' }).automatic?.key).toBe('ENG-12')
  })

  it('treats passing URL mentions like passing keys, including Markdown links', () => {
    for (const link of [url, '[ENG-10](' + url + ')']) {
      expect(match({ firstMessage: 'Use ' + link + ' as an example' })).toEqual({
        automatic: null, suggestions: [{ key: 'ENG-10', source: 'message', scoped: true }],
      })
      expect(match({ firstMessage: 'Fix ' + link }).automatic).toEqual({ key: 'ENG-10', source: 'message', scoped: true })
    }
  })

  it('counts repeated keys only once, retaining workspace proof for that key alone', () => {
    expect(match({ title: 'ENG-10: Follow up on eng-10', firstMessage: url, worktree, git })).toEqual({
      automatic: { key: 'ENG-10', source: 'title', scoped: true }, suggestions: [],
    })
    expect(match({ title: 'ENG-100', firstMessage: url }).automatic?.scoped).toBe(false)
  })

  it('takes only the issue path segment from URLs in this workspace', () => {
    expect(match({ firstMessage: url }).automatic).toEqual({ key: 'ENG-10', source: 'message', scoped: true })
    expect(match({ title: 'Review https://linear.app/acme/issue/ENG-12.' }).automatic?.key).toBe('ENG-12')
    expect(match({ firstMessage: url }, null)).toEqual(empty)
    expect(match({ title: url }, 'other')).toEqual(empty)
    expect(match({ title: '[ENG-10](' + url + ')' }, 'other')).toEqual(empty)
    expect(match({ title: '[ENG-10](<https://linear.app/other/issue/ENG-10>)' })).toEqual(empty)
    expect(match({ title: '[Reports](https://linear.app/acme/issue/ENG-10)' }).automatic?.key).toBe('ENG-10')
    expect(match({ title: 'ENG-11 ' + url }, 'other').automatic?.key).toBe('ENG-11')
  })

  it('keeps adjacent Markdown links separate and stops on ambiguity', () => {
    const title = '[A](https://linear.app/acme/issue/ENG-10/one),[B](https://linear.app/acme/issue/ENG-11/two)'
    expect(match({ title })).toEqual({
      automatic: null,
      suggestions: [{ key: 'ENG-10', source: 'title', scoped: true }, { key: 'ENG-11', source: 'title', scoped: true }],
    })
  })

  it('keeps escaped Markdown parentheses and backslashes inside the URL', () => {
    expect(match({ title: '[A](https://example.org/wiki/Spec\\)/ENG-10)' })).toEqual(empty)
    for (const path of ['Spec\\(', 'Spec\\\\']) {
      const title = '[A](https://example.org/' + path + '),[B](https://linear.app/acme/issue/ENG-11)'
      expect(match({ title }).automatic).toEqual({ key: 'ENG-11', source: 'title', scoped: true })
    }
  })

  it('does not recover keys from other URLs, including misleading hosts', () => {
    for (const title of ['http://linear.app/acme/issue/ENG-10', 'https://linear.app.example/acme/issue/ENG-10',
      'https://example.org/wiki/Feature_(spec)/ENG-10',
      '[ENG-10](https://example.org/wiki/Feature_(nested_(spec))/ENG-10)',
      'https://example.org/?next=https://linear.app/acme/issue/ENG-10', 'https://linear.app/acme/project/ENG-10']) {
      expect(match({ title })).toEqual(empty)
    }
  })

  it('uses only a dedicated worktree name or its branch and stops if they disagree', () => {
    const named = { ...worktree, name: 'eng-12-reports' }
    expect(match({ worktree: named }).automatic).toEqual({ key: 'ENG-12', source: 'worktree', scoped: false })
    expect(match({ worktree, git }).automatic).toEqual({ key: 'ENG-10', source: 'branch', scoped: false })
    expect(match({ worktree: named, git }).automatic).toBeNull()
    expect(match({ folder: '~/eng-21', git })).toEqual({
      automatic: null, suggestions: [{ key: 'ENG-10', source: 'branch', scoped: false }],
    })
  })

  it('attributes a match to the dedicated branch when a passing mention names the same key', () => {
    expect(match({ firstMessage: 'Use ENG-10 as an example', worktree, git })).toEqual({
      automatic: { key: 'ENG-10', source: 'branch', scoped: false }, suggestions: [],
    })
  })

  it('only suggests the branch when another family uses the checkout through a child', () => {
    const rows = [outsideRow({ id: 'one', worktree, git }), outsideRow({ id: 'two' }),
      outsideRow({ id: 'child', parentId: 'two', worktree })]
    const result = linkCandidates(rows, 'acme')
    expect(result.get('claude:one')).toEqual({ automatic: null, suggestions: [{ key: 'ENG-10', source: 'branch', scoped: false }] })
    expect(result.get('claude:two')).toEqual(empty)
  })

  it('deduplicates before grouping descendants and counts retained families once', () => {
    const rows = [
      outsideRow({ id: 'one', title: 'ENG-44' }),
      outsideRow({ id: 'run', cardKey: 'claude:one', kind: 'run', worktree, git, lastActivityAt: '2020-01-01T00:00:00Z' }),
      outsideRow({ id: 'child', parentId: 'one', firstMessage: 'Fix ENG-88', worktree }),
      outsideRow({ id: 'grandchild', parentId: 'child', title: 'ENG-99', worktree }),
    ]
    expect([...linkCandidates(rows, 'acme')]).toEqual([
      ['claude:one', { automatic: { key: 'ENG-10', source: 'branch', scoped: false }, suggestions: [] }],
    ])
  })

  it('keeps the parent marker when a continuation replaces the child on its native card', () => {
    const child = outsideRow({ id: 'child', hasParent: true })
    const resumed = outsideRow({ id: 'run', kind: 'run', cardKey: child.cardKey, title: 'ENG-10' })
    expect(linkCandidates([child, resumed], 'acme').size).toBe(0)
  })

  it('only suggests created tickets and filters foreign workspaces', () => {
    const created = { ...ticket, url: 'https://linear.app/acme/issue/ENG-20/export' }
    expect(match({ tickets: [ticket, created] })).toEqual({
      automatic: null, suggestions: [{ key: 'ENG-20', source: 'created', scoped: true }],
    })
    expect(match({ tickets: [created] }, 'other')).toEqual(empty)
  })
})
