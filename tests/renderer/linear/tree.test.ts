import { describe, expect, it } from 'vitest'
import type { Issue } from '../../../src/shared/linear'
import { projectTree, type Projection, type TreeView } from '../../../src/shared/linearTree'

function issue(key: string, fields: Partial<Issue> = {}): Issue {
  return {
    id: 'uuid-' + key, key, title: key, projectId: 'project', parent: null,
    url: 'https://linear.app/example/issue/' + key, status: 'Todo', statusType: 'unstarted',
    ...fields,
  }
}

const view: TreeView = { all: false, query: '', folds: {}, revealed: new Set() }
const keys = (tree: Projection) => tree.rows.map(row => row.issue.key)

const parent = issue('ENG-8', { title: 'API migration' })
const endpoints = issue('ENG-10', { parent: parent.id, title: 'Migrate endpoints' })
const issues = [
  issue('ENG-12', { parent: parent.key }), issue('ENG-20'), endpoints,
  parent, issue('ENG-9', { parent: parent.id, status: 'Done', statusType: 'completed' }),
]
const activity = new Map([[endpoints.id, { working: 1, waiting: 1 }]])

describe('projectTree', () => {
  it('siblings sort numerically and search keeps all project totals', () => {
    const open = projectTree(issues, activity, view)
    const search = projectTree(issues, activity, { ...view, query: 'endpoints' })

    expect(keys(open)).toEqual(['ENG-8', 'ENG-9', 'ENG-10', 'ENG-12', 'ENG-20'])
    expect(keys(search)).toEqual(['ENG-8', 'ENG-10'])
    expect(search.totals).toEqual({ working: 1, waiting: 1, done: 1, total: 5 })
    expect(search.rows[0]).toMatchObject({ expanded: true, hasChildren: true, done: 1, total: 3 })
    expect(search.rows[1]).toMatchObject({ expanded: false, hasChildren: false, working: 1, waiting: 1 })
  })

  it('reveals an external match through folded ancestors without recording a fold', () => {
    const folded = { ...view, folds: { [parent.id]: false } }
    const searched = projectTree(issues, new Map(), {
      ...folded, query: 'Review endpoint changes', matchingIssues: new Set([endpoints.id]),
    })
    expect(keys(searched)).toEqual(['ENG-8', 'ENG-10'])
    expect(searched.revealed.size).toBe(0)
    expect(keys(projectTree(issues, new Map(), folded))).toEqual(['ENG-8', 'ENG-20'])
  })

  it('retains live paths and counts even when the search hides every active issue', () => {
    const working = new Map([[endpoints.id, { working: 1, waiting: 0 }]])
    const revealed = new Set(['earlier'])
    const search = projectTree(issues, working, { ...view, query: 'ENG-20', revealed })
    expect(keys(search)).toEqual(['ENG-20'])
    expect(search.totals).toEqual({ working: 1, waiting: 0, done: 1, total: 5 })
    expect(search.revealed).toEqual(new Set(['earlier', parent.id]))
    expect(revealed).toEqual(new Set(['earlier']))
  })

  it('a folded parent still reports its children', () => {
    const closed = { ...view, folds: { [parent.id]: false } }
    const folded = projectTree(issues, activity, closed)
    const showAll = projectTree(issues, activity, { ...closed, all: true })
    const search = projectTree(issues, activity, { ...closed, query: ' eng-10 ' })
    const restored = projectTree(issues, activity, closed)

    expect(keys(folded)).toEqual(['ENG-8', 'ENG-20'])
    expect(folded.rows[0]).toMatchObject({ expanded: false, waiting: 1, done: 1, total: 3 })
    expect(keys(showAll)).toContain('ENG-12')
    expect(keys(search)).toEqual(['ENG-8', 'ENG-10'])
    expect(keys(restored)).toEqual(keys(folded))
    expect(closed.revealed.size).toBe(0)
  })

  it('keeps idle roots visible and opens only chosen branches outside temporary overrides', () => {
    const idle = new Map()
    expect(keys(projectTree(issues, idle, view))).toEqual(['ENG-8', 'ENG-20'])
    const open = projectTree(issues, idle, { ...view, folds: { [parent.id]: true } })
    expect(keys(open)).toContain('ENG-12')
    const search = projectTree(issues, idle, { ...view, all: true, query: 'api MIGRATION' })
    expect(keys(search)).toEqual(['ENG-8'])
    expect(search.revealed.size).toBe(0)
    expect(keys(projectTree(issues, idle, { ...view, query: 'unknown' }))).toEqual([])
  })

  it('reveals a picker target through folded ancestors without rewriting the saved view', () => {
    const leaf = issue('OPS-3', { parent: endpoints.id })
    const folded = { ...view, folds: { [parent.id]: false, [endpoints.id]: false } }
    const jumped = projectTree([...issues, leaf], new Map(), { ...folded, jump: { id: leaf.id } })
    expect(jumped.rows.filter(r => r.onPath).map(r => r.issue.key)).toEqual(['ENG-8', 'ENG-10'])
    expect(keys(jumped)).toContain('OPS-3')
    expect(keys(projectTree([...issues, leaf], new Map(), folded))).toEqual(['ENG-8', 'ENG-20'])
  })

  it('keeps paths through completed ancestors open after activity ends, until revisit', () => {
    const root = issue('ENG-1', { status: 'Done', statusType: 'completed' })
    const middle = issue('ENG-2', { parent: root.id, status: 'Done', statusType: 'completed' })
    const leaf = issue('ENG-3', { parent: middle.key })
    const nested = [leaf, root, middle]
    const live = projectTree(nested, new Map([[leaf.id, { working: 0, waiting: 1 }]]), view)
    expect(live.rows.map(row => row.depth)).toEqual([0, 1, 2])
    expect(live.revealed).toEqual(new Set([root.id, middle.id]))
    expect(live.totals).toEqual({ working: 0, waiting: 1, done: 2, total: 3 })
    expect(live.rows[0]).toMatchObject({ waiting: 1, done: 1, total: 2 })
    expect(live.rows[1]).toMatchObject({ waiting: 1, done: 0, total: 1 })

    const remembered = { ...view, revealed: live.revealed }
    expect(keys(projectTree(nested, new Map(), remembered))).toEqual(['ENG-1', 'ENG-2', 'ENG-3'])
    const folded = projectTree(nested, new Map(), { ...remembered, folds: { [middle.id]: false } })
    expect(keys(folded)).toEqual(['ENG-1', 'ENG-2'])
    expect(keys(projectTree(nested, new Map(), view))).toEqual(['ENG-1'])
  })

  it('adds direct and descendant activity even when canceled issues are excluded from progress', () => {
    const canceled = issue('ENG-2', { parent: parent.id, status: 'Canceled', statusType: 'canceled' })
    const counts = new Map([
      [parent.id, { working: 2, waiting: 1 }], [canceled.id, { working: 1, waiting: 2 }],
    ])
    const tree = projectTree([canceled, parent], counts, view)
    expect(tree.totals).toEqual({ working: 3, waiting: 3, done: 0, total: 1 })
    expect(tree.rows[0]).toMatchObject({ working: 3, waiting: 3, done: 0, total: 0 })
    expect(tree.rows[1]).toMatchObject({ working: 1, waiting: 2, done: 0, total: 0 })
  })

  it('sorts ties by team and then UUID and promotes issues whose parent is outside the project', () => {
    const orphan = issue('APP-2', { parent: 'outside' })
    const tree = projectTree([
      issue('ENG-2', { id: 'b' }), issue('ENG-2', { id: 'a' }), orphan, issue('ZZ-1'),
    ], new Map(), view)
    expect(tree.rows.map(row => row.issue.id)).toEqual(['uuid-ZZ-1', orphan.id, 'a', 'b'])
    expect(tree.rows[1]).toMatchObject({ depth: 0, missingParent: true })
    expect(tree.rows[0].missingParent).toBe(false)
  })

  it('breaks each cycle at its lowest sorted member, even if reached via a lower numbered child', () => {
    const cycleInput = [
      issue('ENG-1', { parent: 'ENG-10' }), issue('ENG-10', { parent: 'ENG-7' }),
      issue('ENG-7', { parent: 'ENG-9' }), issue('ENG-9', { parent: 'ENG-10' }),
      issue('ENG-6', { parent: 'ENG-6' }),
    ]
    const cycle = projectTree(cycleInput, new Map(), { ...view, all: true })
    expect(keys(cycle).sort()).toEqual(cycleInput.map(i => i.key).sort())
    expect(keys(cycle)).toEqual(['ENG-6', 'ENG-7', 'ENG-10', 'ENG-1', 'ENG-9'])
    expect(cycle.rows.map(row => row.depth)).toEqual([0, 0, 1, 2, 2])
    expect(cycle.totals.total).toBe(5)
  })
})
