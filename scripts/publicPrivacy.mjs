// Publishing checks the immutable Git objects, including names and messages. Private matchers and
// reviewed fixture IDs stay in the common Git directory, outside every worktree and published tree.
import { isUtf8 } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function publicationCheck(gitDir, urls, { required = false } = {}) {
  const path = join(gitDir, 'orbit-public.json')
  // Match the repository even behind an SSH alias, alternate port or a separate push URL.
  const official = urls.some((url) => /(?:^|[/:])jinkxed\/orbit(?:\.git)?\/?$/i.test(url.trim()))
  if (!required && !official && !existsSync(path)) return () => {}
  const policy = readFileSync(path)
  let rules, approved, ids
  try {
    if (!isUtf8(policy)) throw new Error()
    const { patterns, reviewed, fixtureIds } = JSON.parse(policy.toString())
    const strings = (list) => Array.isArray(list) && list.every((entry) => typeof entry === 'string' && entry.length)
    if (!strings(patterns) || !patterns.length || !strings(reviewed) || !strings(fixtureIds)) throw new Error()
    rules = patterns.map((p) => new RegExp(p, 'i'))
    approved = new Set(reviewed)
    ids = new Set(fixtureIds)
  } catch {
    throw new Error('Invalid private publication policy')
  }
  // The parent read from origin must already be public at the only destination of the push.
  if (urls.length > 2 || urls.some((url) => url !== urls[0])) {
    throw new Error('Protected publication requires one matching fetch and push URL')
  }
  const checked = new Set()
  function check(text, location) {
    if (rules.some((rule) => rule.test(text))) throw new Error(`Private content in ${location}`)
    for (const [id] of text.matchAll(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi)) {
      if (!ids.has(id.toLowerCase())) throw new Error(`Unreviewed identifier in ${location}`)
    }
  }

  return (tree, summary, author) => {
    const metadata = author === undefined ? summary : `${summary}\n${author}`
    check(metadata, 'public commit metadata')
    const key = JSON.stringify([tree, metadata])
    if (checked.has(key)) return
    const git = (args, input) => execFileSync('git', ['--git-dir', gitDir, ...args], { input, maxBuffer: 256 * 1024 * 1024 })
    const listing = git(['ls-tree', '-rtz', tree])
    if (!isUtf8(listing)) throw new Error('Unpublishable filename encoding in Git tree')
    const input = [metadata]
    const files = []
    for (const entry of listing.toString().split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t')
      const [, kind, oid] = entry.slice(0, tab).split(' ')
      const name = entry.slice(tab + 1)
      check(name, 'tracked filename')
      input.push(name)
      if (kind === 'tree') continue
      if (kind !== 'blob' || /(^|\/)(\.env(?:\..*)?|orbit-public\.json|orbit-local\.md|[^/]+\.(sqlite3?|db|p12|p8|key|pem))$/i.test(name)) {
        throw new Error('Unpublishable file in Git tree')
      }
      files.push({ name, oid })
    }
    const data = git(['cat-file', '--batch'], files.map(({ oid }) => oid + '\n').join(''))
    let offset = 0
    for (const { name, oid } of files) {
      const end = data.indexOf(10, offset)
      const [hash, type, size] = data.toString('ascii', offset, end).split(' ')
      if (hash !== oid || type !== 'blob') throw new Error('Cannot inspect Git object')
      const blob = data.subarray(end + 1, end + 1 + Number(size))
      offset = end + 2 + blob.length
      if (/\.jsonl$/i.test(name) && !approved.has(oid)) throw new Error(`Unreviewed recording in ${name}`)
      if (blob.includes(0) || !isUtf8(blob)) {
        if (!approved.has(oid)) throw new Error(`Unreviewed binary in ${name}`)
        continue
      }
      const text = blob.toString()
      check(text, name)
      // Keep known dummy credentials and the release index's commit hashes out of the entropy check.
      input.push(secretInput(name, text))
    }
    try {
      execFileSync('gitleaks', ['stdin', '--redact', '--no-banner', '--ignore-gitleaks-allow'], {
        cwd: gitDir, input: input.join('\n'), stdio: 'pipe', env: { PATH: process.env.PATH, HOME: process.env.HOME },
      })
    } catch (err) {
      throw new Error(err.status === 1 ? 'Gitleaks found a possible secret. Inspect the candidate locally with redaction.' : 'Gitleaks could not scan the candidate.')
    }
    checked.add(key)
  }
}

function secretInput(name, text) {
  if (name === 'scripts/release-note-rewrites.json') return text.replace(/^  "[a-f0-9]{40}":/gm, '  "commit":')
  if (!name.startsWith('tests/')) return text
  return text.replace(/'(?:sk-or-v1-0123456789abcdef(?:0123456789abcdef)?|abcdef0123456789|claude-haiku-4-5-20251001|hours\.capacity\.0)'/g, "'sample'")
}
