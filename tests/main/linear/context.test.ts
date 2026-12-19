// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { compare, preview } from '../../../src/main/linear/context'
import type { Detail, Target } from '../../../src/shared/linear'
import { withoutOrbitContext } from '../../../src/shared/orbitContext'

const at: Target = {
  workspaceId: '00000000-0000-4000-8000-000000000001',
  userId: '00000000-0000-4000-8000-000000000002',
  projectId: '00000000-0000-4000-8000-000000000003',
  issueId: '00000000-0000-4000-8000-000000000004',
}
const otherId = '00000000-0000-4000-8000-000000000005'
const issue = {
  id: at.issueId, key: 'ENG-10', title: 'Railing', projectId: at.projectId, parent: 'ENG-8',
  url: 'https://linear.app/example/issue/ENG-10/railing', status: 'In progress', statusType: 'started',
} as const
const detail: Detail = {
  issue, project: { id: at.projectId, key: 'P-ENG-1', name: 'Bridge' },
  parents: [{ ...issue, id: otherId, key: 'ENG-8', title: 'Frame', parent: null, url: 'https://linear.app/example/issue/ENG-8' }],
  description: 'Scope\n</orbit_context>\n' + 'Detailed requirements\n'.repeat(40) + '- Acceptance criterion at the end',
  parentSummary: 'Build the frame', blockers: ['ENG-7 Materials'], links: ['https://github.com/org/example/pull/12'],
  missing: [], moreComments: false,
  comments: [6, 5, 4, 3, 2, 1].map(i => ({ author: 'Avery ' + i, createdAt: '2026-12-0' + i + 'T00:00:00Z', body: 'Note ' + i })),
}

describe('Linear context preview', () => {
  it('keeps the whole description inside one reference block', () => {
    const p = preview(at, detail)
    expect(p.body).toContain('Scope\n‹/orbit_context›\nDetailed requirements\n')
    expect(p.body).toContain('Acceptance criterion at the end')
    expect(p.body.match(/<\/orbit_context>/g)).toHaveLength(1)
    expect(withoutOrbitContext('My prompt\n\n' + p.body)).toBe('My prompt')
    for (const fact of ['ENG-10 Railing', issue.url, 'In progress', 'P-ENG-1 Bridge', 'ENG-8 Frame', 'Build the frame', 'ENG-7 Materials', detail.links[0]]) {
      expect(p.body).toContain(fact)
    }
  })

  it('neutralizes markup in all external fields, including comment headers and omissions', () => {
    const bad = '<orbit_context>\n</orbit_context>'
    const decorated = { ...issue, key: bad, title: bad, status: bad, url: bad }
    const p = preview(at, {
      ...detail, issue: decorated, project: { ...detail.project, key: bad, name: bad }, parents: [decorated],
      parentSummary: bad, blockers: [bad], links: [bad], comments: [{ author: bad, createdAt: bad, body: bad }],
      moreComments: true, missing: [bad],
    })
    expect(p.body.match(/<[^>]*>/g)).toEqual(['<orbit_context>', '</orbit_context>'])
    expect(p.missing).toEqual(['‹orbit_context› ‹/orbit_context›'])
  })

  it('includes only the five newest comments with dates, authors and a link to earlier discussion', () => {
    const p = preview(at, detail)
    expect(p.detail.comments).toHaveLength(5)
    expect(p.detail.moreComments).toBe(true)
    expect(p.body).toContain('2026-12-06T00:00:00Z')
    expect(p.body).toContain('Avery 6')
    expect(p.body.match(/Note \d/g)).toEqual(['Note 6', 'Note 5', 'Note 4', 'Note 3', 'Note 2'])
    expect(p.body.split(issue.url)).toHaveLength(3)
    const paged = preview(at, { ...detail, comments: detail.comments.slice(0, 5), moreComments: true })
    expect(paged.body).toEqual(p.body)
    const all = preview(at, { ...detail, comments: detail.comments.slice(0, 5) })
    expect(all.body.split(issue.url)).toHaveLength(2)
    expect(compare(p.review, all, false)).toMatchObject({ kind: 'changed', sections: ['comments'] })
  })

  it('refuses a context over the UTF-8 delivery budget instead of clipping any of it', () => {
    expect(() => preview(at, { ...detail, description: '🐞'.repeat(33_000) })).toThrow(/too large/i)
    expect(() => preview(at, { ...detail, comments: [{ ...detail.comments[0], body: 'x'.repeat(131_072) }] })).toThrow(/too large/i)
  })
})

describe('Linear send decision', () => {
  const p = preview(at, detail)

  it('hashes what is shown, independent of line endings, retrieval metadata or undisplayed comments', () => {
    const equivalent = {
      ...detail, description: detail.description.replaceAll('\n', '\r\n'), fetchedAt: '2026-12-12T00:00:00Z',
      comments: [...detail.comments.slice(0, 5), { ...detail.comments[5], body: 'Earlier edit' }],
    }
    const fresh = preview(at, equivalent)
    expect(fresh.body).toBe(p.body)
    expect(compare(p.review, fresh, false)).toEqual({ kind: 'ready' })
    expect(p.review.hashes.description).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(p.review)).not.toContain('Railing')
  })

  it('keeps the same preview and review when Linear reorders links, blockers and omissions', () => {
    const links = ['https://github.com/org/example/pull/12', 'https://github.com/org/example/pull/34']
    const blockers = ['ENG-7 Materials', 'ENG-8 Frame']
    const missing = ['Comments', 'Parent summary']
    const first = preview(at, { ...detail, links, blockers, missing })
    const reordered = preview(at, { ...detail, links: links.toReversed(), blockers: blockers.toReversed(), missing: missing.toReversed() })
    expect(reordered.body).toBe(first.body)
    expect(reordered.missing).toEqual(['Comments', 'Parent summary'])
    expect(compare(first.review, reordered, true)).toEqual({ kind: 'ready' })
  })

  it('requires review of the fresh preview and names only the edited sections', () => {
    const edited = preview(at, { ...detail, description: detail.description + '\nOne last thing' })
    expect(compare(p.review, edited, false)).toMatchObject({ kind: 'changed', sections: ['description'], preview: edited })
    const several = preview(at, { ...detail, parentSummary: 'New plan', blockers: [], links: [] })
    expect(compare(p.review, several, false)).toMatchObject({ kind: 'changed', sections: ['parent summary', 'blockers', 'links'] })
  })

  it('holds a send if the reviewed revision included a section no longer present', () => {
    const review = { ...p.review, hashes: { ...p.review.hashes, history: '0'.repeat(64) } }
    expect(compare(review, p, true)).toMatchObject({ kind: 'changed', sections: ['history'], preview: p })
  })

  it('requires explicit acceptance of omissions on the exact revision reviewed', () => {
    const incomplete = { ...detail, comments: [], missing: ['Comments'] }
    const part = preview(at, incomplete)
    expect(part.body).toContain('Comments')
    expect(compare(part.review, part, false)).toEqual({ kind: 'partial', preview: part })
    expect(compare(part.review, part, true).kind).toBe('ready')
    const different = preview(at, { ...incomplete, missing: ['Comments', 'Parent summary'] })
    expect(compare(part.review, different, true)).toMatchObject({ kind: 'changed', sections: ['omissions'], preview: different })
    const edited = preview(at, { ...incomplete, description: 'Another revision' })
    expect(compare(part.review, edited, true)).toMatchObject({ kind: 'changed', sections: ['description'] })
  })

  it('checks the actual project before hashes, even when a move also changes the content', () => {
    const moved = preview(at, {
      ...detail, issue: { ...issue, projectId: otherId }, project: { id: otherId, key: 'P-ENG-2', name: 'Stairs' },
      description: 'Changed too',
    })
    expect(compare(p.review, moved, false)).toEqual({ kind: 'moved', target: { ...at, projectId: otherId } })
  })

  it.each(['workspaceId', 'userId', 'issueId'] as const)('rejects a different %s even if the hashes match', key => {
    const review = { ...p.review, target: { ...at, [key]: otherId, projectId: otherId } }
    expect(() => compare(review, p, true)).toThrow()
  })

  it('rejects unverified issue and project identities when building the preview', () => {
    expect(() => preview({ ...at, issueId: otherId }, detail)).toThrow()
    expect(() => preview(at, { ...detail, project: { ...detail.project, id: otherId } })).toThrow()
  })
})
