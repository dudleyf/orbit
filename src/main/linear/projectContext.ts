import { projectSections, type ProjectDetail, type ProjectPreview, type Selection } from '../../shared/linear'
import { ContextTooLargeError, contextReference } from './context'
import { LinearAccessError, type LinearReader } from './reader'

export class ProjectContextTooLargeError extends ContextTooLargeError {
  constructor(readonly projectUrl: string) { super() }
}

export function projectPreview(at: Selection, detail: ProjectDetail): ProjectPreview {
  const { target, missing, sections } = projectSections(at, detail)
  try {
    const { body, hashes } = contextReference(sections)
    return { review: { target, hashes }, body, missing }
  } catch (error) {
    // The reader verified the project URL. The reference itself stays inside main.
    if (error instanceof ContextTooLargeError) throw new ProjectContextTooLargeError(detail.url)
    throw error
  }
}

export async function readProjectPreview(reader: LinearReader, at: Selection, signal: AbortSignal): Promise<ProjectPreview> {
  try {
    const detail = await reader.projectDetail(at, signal)
    signal.throwIfAborted()
    return projectPreview(at, detail)
  } catch (error) {
    if (signal.aborted) throw new LinearAccessError('unavailable', 'Orbit is closing.')
    throw error
  }
}
