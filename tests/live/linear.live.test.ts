import { expect, it } from 'vitest'
import { createReader } from '../../src/main/linear/reader'
import { codexBinPath } from '../../src/main/providers/codex/binary'
import { isUuid } from '../../src/shared/guards'
import { isTicketId } from '../../src/shared/tickets'

// Runs only in the isolated live suite. Optional selectors pick a small project and child on this account.
// Each operation uses the installed Codex transport in a fresh scratch directory. Never print connector data.
it.skipIf(process.env['ORBIT_LIVE'] !== '1' || !process.env['ORBIT_LINEAR_KEY'])('finds a project by issue key and number', async () => {
  const reader = createReader(async () => codexBinPath())
  const signal = new AbortController().signal
  const key = process.env['ORBIT_LINEAR_KEY']!
  const { scope, projects } = await reader.catalog(signal)
  expect(projects.every(p => typeof p.mine === 'boolean')).toBe(true)
  const exact = await reader.lookup(scope, key, signal)
  const numeric = await reader.lookup(scope, key.split('-')[1], signal)
  const match = exact.find(i => i.key === key)
  expect(!!match && projects.some(p => p.id === match.projectId)).toBe(true)
  expect(numeric.some(i => i.id === match?.id)).toBe(true)
  console.log({ projects: projects.length, mine: projects.filter(p => p.mine).length, matches: numeric.length })
})

it.skipIf(process.env['ORBIT_LIVE'] !== '1')('reads a Linear project and a parent/child pair through Codex', async () => {
  const reader = createReader(async () => codexBinPath())
  const signal = new AbortController().signal
  const { scope, projects } = await reader.catalog(signal)
  const identity = isUuid(scope.userId) && isUuid(scope.workspaceId)
  expect(identity).toBe(true)
  const projectId = process.env['ORBIT_LINEAR_PROJECT'] ?? projects[0]?.id
  if (!projects.some(project => project.id === projectId)) throw new Error('Choose an accessible ORBIT_LINEAR_PROJECT UUID.')
  const at = { ...scope, projectId }
  const issues = await reader.issues(at, signal)
  const parentOf = (ref: string | null) => issues.find(i => i.id === ref || i.key === ref)
  const issueId = process.env['ORBIT_LINEAR_ISSUE']
  const child = issues.find(i => (!issueId || issueId === i.id) && parentOf(i.parent))
  if (!child) throw new Error('Choose a project and ORBIT_LINEAR_ISSUE UUID with an in-project parent.')
  const parent = parentOf(child.parent)!
  const detail = await reader.detail({ ...at, issueId: child.id }, signal)
  const sameIssue = isTicketId(child.key) && detail.issue.id === child.id && detail.project.id === projectId
  const parentMatches = detail.parents.at(-1)?.id === parent.id
  const commentsRead = !detail.missing.includes('Comments') && detail.comments.length <= 5
  console.log({ projects: projects.length, issues: issues.length, identity, sameIssue, parentMatches, commentsRead, comments: detail.comments.length })
  expect(sameIssue && parentMatches && commentsRead).toBe(true)
})
