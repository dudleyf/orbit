import type { Issue } from './linear'

export type Counts = { working: number; waiting: number }
export type TreeView = {
  all: boolean
  query: string
  matchingIssues?: ReadonlySet<string>
  includeUnmatched?: boolean
  /** A picker jump opens just this path for the visit, independently of previously saved folds. */
  jump?: { id: string }
  /** Explicit choices by issue UUID. True means open, false means closed. */
  folds: Record<string, boolean>
  revealed: Set<string>
}

type Totals = Counts & { done: number; total: number }
type Row = Totals & {
  issue: Issue
  depth: number
  expanded: boolean
  hasChildren: boolean
  onPath?: boolean
  missingParent: boolean
}
export type Projection = {
  totals: Totals
  rows: Row[]
  /** Carry these ancestor UUIDs forward until the next project visit. */
  revealed: Set<string>
}

type Branch = {
  issue: Issue
  team: string
  number: number
  parent?: Branch
  children: Branch[]
  missingParent: boolean
  totals: Totals
  matches: boolean
  onPath?: boolean
}

function compare(a: Branch, b: Branch): number {
  return a.number - b.number || a.team.localeCompare(b.team) || a.issue.id.localeCompare(b.issue.id)
}

function forest(branches: Branch[]): Branch[] {
  const index = new Map<string, Branch>()
  for (const branch of branches) {
    index.set(branch.issue.id, branch)
    index.set(branch.issue.key, branch)
  }
  for (const branch of branches) {
    if (branch.issue.parent === null) continue
    branch.parent = index.get(branch.issue.parent)
    branch.missingParent = !branch.parent
  }

  // A path can enter a cycle below its lowest member. Only the repeated part is a cycle.
  const seen = new Set<Branch>()
  for (const start of branches) {
    const path: Branch[] = []
    let node: Branch | undefined = start
    while (node && !seen.has(node)) {
      path.push(node)
      seen.add(node)
      node = node.parent
    }
    if (!node) continue
    const repeat = path.indexOf(node)
    if (repeat >= 0) {
      const [first] = path.slice(repeat).sort(compare)
      first.parent = undefined
    }
  }

  const roots: Branch[] = []
  for (const branch of branches.sort(compare)) {
    if (branch.parent) branch.parent.children.push(branch)
    else roots.push(branch)
  }
  return roots
}

export function projectTree(issues: Issue[], activity: Map<string, Counts>, view: TreeView): Projection {
  const query = view.query.trim().toLowerCase()
  const filter = !!query && !view.includeUnmatched
  const revealed = new Set(view.revealed)
  const branches: Branch[] = issues.map(issue => {
    const [team, number] = issue.key.split('-')
    const { working, waiting } = activity.get(issue.id) ?? { working: 0, waiting: 0 }
    return {
      issue, team, number: Number(number), children: [], missingParent: false,
      totals: { working, waiting, done: 0, total: 0 },
      matches: !query || !!view.matchingIssues?.has(issue.id)
        || issue.key.toLowerCase().includes(query) || issue.title.toLowerCase().includes(query),
    }
  })
  const roots = forest(branches)

  // Visit children before their parents, including branches hidden by a fold or the search.
  const totals: Totals = { working: 0, waiting: 0, done: 0, total: 0 }
  const order = [...roots]
  for (const node of order) {
    for (const child of node.children) order.push(child)
  }
  for (const node of order.reverse()) {
    const { parent, issue, totals: counts } = node
    const target = parent?.totals ?? totals
    target.working += counts.working
    target.waiting += counts.waiting
    if (parent) {
      if (node.onPath || issue.id === view.jump?.id) parent.onPath = true
      if (counts.working || counts.waiting) revealed.add(parent.issue.id)
      if (node.matches) parent.matches = true
    }

    // Project progress includes each issue once. Parent rows show descendant progress only.
    const done = Number(issue.statusType === 'completed')
    const total = Number(issue.statusType !== 'canceled')
    target.done += counts.done + done
    target.total += counts.total + total
    if (!node.children.length) {
      counts.done = done
      counts.total = total
    }
  }

  const rows: Row[] = []
  const stack = roots.reverse().map(node => ({ node, depth: 0 }))
  while (stack.length) {
    const { node, depth } = stack.pop()!
    if (filter && !node.matches) continue
    const { issue, children, missingParent } = node
    const hasChildren = children.length > 0
    const open = view.all || node.onPath || (view.folds[issue.id] ?? revealed.has(issue.id))
    const expanded = hasChildren && ((!!query && children.some(child => child.matches)) || (!filter && open))
    rows.push({ issue, depth, expanded, hasChildren, onPath: node.onPath, missingParent, ...node.totals })
    if (expanded) {
      for (const child of children.reverse()) stack.push({ node: child, depth: depth + 1 })
    }
  }
  return { totals, rows, revealed }
}
