import { isUtf8 } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { publicationCheck } from './publicPrivacy.mjs'

// The pack contains original objects, irrespective of local history overlays.
Object.assign(process.env, { GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null', GIT_NO_LAZY_FETCH: '1' })
const git = (args) => execFileSync('git', args, { stdio: 'pipe' })
const text = (args) => git(args).toString().trimEnd()
const main = 'refs/heads/main'

function checkPush(remote, destination, updates) {
  if (!updates) return
  const fields = updates.split(/\s+/)
  const [source, head, ref, base] = fields
  const oid = text(['rev-parse', '--show-object-format']) === 'sha256' ? /^[0-9a-f]{64}$/ : /^[0-9a-f]{40}$/
  if (fields.length !== 4 || ref !== main || source !== head || !oid.test(head) || !oid.test(base) || /^0+$/.test(base)) {
    throw new Error('Only a single raw commit ID update to an existing origin/main is allowed.')
  }

  const fetchUrls = text(['remote', 'get-url', '--all', 'origin'])
  const pushUrls = text(['remote', 'get-url', '--push', '--all', 'origin'])
  if (remote !== 'origin' || destination !== fetchUrls || destination !== pushUrls) {
    throw new Error('Use origin with one matching fetch and push URL.')
  }

  if (text(['rev-parse', '--is-shallow-repository']) !== 'false') throw new Error('The mirror guard requires a full checkout.')
  let sharesHistory = true
  try {
    git(['merge-base', base, main])
  } catch (error) {
    if (error.status !== 1) throw new Error('Cannot verify the remote base. Fetch origin and retry.')
    sharesHistory = false
  }
  if (sharesHistory) throw new Error('The public base shares history with local main.')

  const chain = text(['rev-list', '--reverse', '--parents', `${base}..${head}`]).split('\n')
  let previous = base
  const inspect = publicationCheck(text(['rev-parse', '--path-format=absolute', '--git-common-dir']), [destination], { required: true })
  for (const entry of chain) {
    const [commit, parent, mergeParent] = entry.split(' ')
    if (parent !== previous || mergeParent) throw new Error('Only linear fast-forwards are allowed.')
    const raw = git(['cat-file', 'commit', commit])
    if (!isUtf8(raw) || raw.includes(0)) throw new Error('Unsupported commit metadata encoding.')
    const [treeLine, parentLine, ...metadata] = raw.toString().split('\n')
    const tree = treeLine.slice('tree '.length)
    if (!treeLine.startsWith('tree ') || !oid.test(tree) || parentLine !== `parent ${previous}`) {
      throw new Error('Cannot verify the outgoing commit headers.')
    }
    inspect(tree, metadata.join('\n'))
    previous = commit
  }
  if (previous !== head) throw new Error('Cannot verify the outgoing head.')
}

try {
  checkPush(process.argv[2], process.argv[3], readFileSync(0, 'utf8').trim())
} catch (error) {
  const reason = error.code === 'ENOENT' && error.path?.endsWith('/orbit-public.json')
    ? 'Missing orbit-public.json in the common Git directory.'
    : error.stderr ? 'Could not read required Git objects or configuration.' : error.message
  console.error(`Orbit public mirror pre-push: ${reason}`)
  process.exitCode = 1
}
