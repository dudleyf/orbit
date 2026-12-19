import type { IssueMatch, Project } from '../../shared/linear'

export type ProjectOption = { project: Project; issue?: IssueMatch }

export function suggestions(projects: Project[], text: string, matches: IssueMatch[]): ProjectOption[] {
  const options: ProjectOption[] = []
  for (const issue of matches) {
    const project = projects.find(project => project.id === issue.projectId)
    if (project) options.push({ project, issue })
  }
  const words = text.toLowerCase().split(/\s+/)
  const prefix = text.toUpperCase()
  for (const project of projects) {
    const name = project.name.toLowerCase()
    if (words.every(word => name.includes(word)) || (prefix.startsWith('P-') && project.key.startsWith(prefix))) options.push({ project })
  }
  return options
}
