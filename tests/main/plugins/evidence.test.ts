// @vitest-environment node
import { expect, it } from 'vitest'
import { projectEvidence } from '../../../src/main/plugins/evidence'
import { randomUUID } from 'node:crypto'

it('only accepts observed destinations in the same workspace and rejects moves', () => {
  const proof = projectEvidence('demo')
  const projectId = randomUUID()
  const issueId = randomUUID()
  const input = {projectId, issueId}
  expect(() => proof.destination(input)).toThrow()
  proof.remember({projects:[{uuid:projectId,id:'P-TOOL-1',name:'Demo'}]})
  const row = {uuid:issueId, id:'ENG-1', title:'Visible', archivedAt:null, projectId, url:'https://linear.app/other/issue/ENG-1'}
  proof.remember({issues:[row]})
  expect(proof.destination(input).issue?.url).toBeUndefined()
  proof.remember({...row,projectId:randomUUID()})
  expect(() => proof.destination(input)).toThrow()
})
