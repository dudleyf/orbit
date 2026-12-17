import { trustMode } from './projects-trust-mode'
import { writeTestProfileTrust } from './testProfileTrust'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chromium, type Browser, type Page } from 'playwright'
import { acceptancePaths, ACCEPTANCE_ROOT_PREFIX, FIXTURE_RELEASE_URLS } from '../src/main/plugins/acceptanceMode'
import { publicRef } from '../src/main/plugins/cards'
import { digestOf, GitHubPlugins, type GitHubRelease } from '../src/main/plugins/github'
import type { Records } from '../src/main/plugins/records'
import { sessionCardKey } from '../src/shared/board'
import { keychainUnavailable } from '../src/shared/plugins/install'

const [, , binaryFlag, candidate, mode, first, second] = process.argv
if (binaryFlag !== '--binary' || !candidate) throw new Error('Use --binary <Orbit executable> before the runner arguments')
const approval = trustMode(process.argv.slice(4))
const binary = realpathSync(candidate)
const makeProfile = () => {
  const root = mkdtempSync(join(realpathSync('/private/tmp'), ACCEPTANCE_ROOT_PREFIX))
  for (const name of ['home', 'tmp', 'data', 'electron', 'claude', 'codex', 'bin', 'denied']) {
    mkdirSync(join(root, name), { mode: 0o700 })
  }
  writeFileSync(join(root, '.orbit-plugin-acceptance'), 'orbit\n', { mode: 0o600 })
  return acceptancePaths(root)
}
const paths = makeProfile()
const { root } = paths
const reportPath = join(mkdtempSync('/private/tmp/orbit-plugin-receipt-'), 'report.json')
const profile = process.env['ORBIT_PROJECTS_PROFILE'] ?? 'fresh'
assert(['fresh','converted','empty'].includes(profile))
const extended = process.env['ORBIT_PROJECTS_EXTENDED'] === '1'
const childId = '59500000-0000-4000-8000-000000000003'
const initialRuns = extended ? 3 : 2
const backup = join(root,'backup')
const uuid = (n:number) => '12345678-0000-4000-8000-00000000000'+n
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const before = digestOf(readFileSync(binary))
const dbPath = join(paths.data, 'orbit.db')
const names = ['ENG-10 Synthetic conversation A', 'Synthetic conversation B']
const ids = ['59500000-0000-4000-8000-000000000001', '59500000-0000-4000-8000-000000000002']
const versions = ['1.0.0', '1.1.0']
const fixture = mode === '--fixtures'
const privateRun = mode === '--private'
const fixtureArchiveDir = process.env['ORBIT_PLUGIN_ACCEPTANCE_ARCHIVE_DIR']
if (!fixture && fixtureArchiveDir) throw new Error('A fixture archive directory is valid only in fixture mode')
const [v1, v2] = fixture ? FIXTURE_RELEASE_URLS : [first!, second!]
const checks: Record<string, 'pass' | 'fail'> = {}
const digests: string[] = []
const confirmations = { initialApproval: 0, repeatApproval: 0, update: 0, reapproval: 0, reinstallApproval: 0 }
const installApproval = approval === 'local' ? 'Trust and install' : 'Install with signed approval'
const trustStatus = approval === 'local' ? 'Trusted on this Mac' : 'Signed approval'
let releases: GitHubRelease[] | undefined
const cliFault = join(root, 'gh-fault')
const offlineAttempt = join(root, 'unexpected-gh-attempt')

// Only gh uses the operator's home. Faults exist solely in this disposable PATH.
// Successful requests run the real CLI unchanged, including the binary asset downloads.
function prepareCli() {
  const gh = realpathSync(execFileSync('/usr/bin/which', ['gh'], { encoding: 'utf8' }).trim())
  const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'"
  assert(process.env.HOME)
  const env = ['HOME', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME'].flatMap((key) => {
    const value = process.env[key]
    return value ? ['export ' + key + '=' + quote(value)] : []
  })
  writeFileSync(join(root, 'bin', 'gh'), `#!/bin/sh
if [ -f "${cliFault}" ]; then
  case "$(cat "${cliFault}")" in
    signed-out) exit 1 ;;
    switched) echo '{"login":"different-account","id":123456789}'; exit 0 ;;
    denied) case "$*" in */repos/*) exit 1 ;; esac ;;
    offline) touch "${offlineAttempt}"; exit 1 ;;
  esac
fi
${env.join('\n')}
exec ${quote(gh)} "$@"
`, { mode: 0o700 })
}

let browser: Browser | undefined
let child: ChildProcess | undefined
const delay = (ms: number) => new Promise((done) => setTimeout(done, ms))

function seed() {
  writeFileSync(join(root, 'bin', 'claude'), '#!/bin/sh\nif [ "$1" = "--version" ]; then printf "2.0.0 (Claude Code)\\n"; fi\n', { mode: 0o700 })
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(readFileSync('src/main/store/schema.sql', 'utf8'))
    const setting = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?)')
    for (const [key, value] of Object.entries({
      'agent.preferred': 'claude', 'onboarding.done': '1', 'ui.layout': 'top',
      'ui.selected': 'board', appearance: JSON.stringify({ color: 'default' }),
    })) setting.run(key, value)
    setting.run('linear.folder',join(root,'home'))
    if (profile !== 'fresh') setting.run('linear.'+uuid(1)+'.'+uuid(2)+'.stack',JSON.stringify({
      pins:profile==='empty'?[]:[uuid(3)],includeActive:true,all:false
    }))
    const insert = db.prepare("INSERT INTO runs (id,instruction,title,provider,native_ref,status,started_at,ended_at,last_event_at,has_output) VALUES(?,?,?,'claude',?,'completed',?,?,?,1)")
    for (const [index, id] of ids.entries()) insert.run(id, 'Original instructions', names[index]!, id, Date.now() - 1000, Date.now(), Date.now())
    if (extended) {
      const at = Date.now() - 35 * 86400000
      insert.run(childId, 'Synthetic only', 'Waiting for review', childId, at, at, at)
      db.prepare('UPDATE runs SET parent_ref=? WHERE id=?').run('claude:'+ids[0],childId)
    }
    db.exec("UPDATE runs SET generated_title = title")
    if (profile !== 'fresh') {
      db.prepare('INSERT INTO linear_session_links(run_id,request_id,workspace_id,user_id,issue_id) VALUES(?,?,?,?,?)')
        .run(ids[0]!,uuid(6),uuid(1),uuid(2),uuid(4))
      db.prepare("INSERT INTO linear_card_links(card_key,workspace_id,user_id,primary_id,source,started_at,related_ids,revision) VALUES(?,?,?,?,'manual',?,'[]',2)")
        .run('claude:'+ids[0],uuid(1),uuid(2),uuid(4),Date.now())
    }
    db.prepare("INSERT INTO linear_tickets (id,title,status) VALUES ('FIX-595','Synthetic existing ticket','Todo')").run()
    db.prepare("INSERT INTO session_tickets VALUES ('FIX-595','claude',?,?)").run(ids[0]!, Date.now())
  } finally {
    db.close()
  }
}

async function start(profilePaths = paths): Promise<Page> {
  const { root, data, home, electron } = acceptancePaths(profilePaths.root)
  const args = ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1']
  const accountHome = userInfo().homedir
  if (approval === 'local') {
    assert.equal(existsSync(join(data, 'connector-trust', 'profile.sig')), false)
    args.push('--user-data-dir=' + electron)
  }
  assert.equal(digestOf(readFileSync(binary)), before)
  const running = spawn(binary, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ORBIT_CLAUDE_BIN: join(root,'bin','claude'), ORBIT_CODEX_BIN: join(root,'bin','codex'), HOME: approval === 'local' ? accountHome : home, TMPDIR: join(root, 'tmp'), PATH: join(root, 'bin') + ':/usr/bin:/bin:/usr/sbin:/sbin',
      ORBIT_PLUGIN_ACCEPTANCE_ROOT: root, ORBIT_PLUGIN_ACCEPTANCE_FIXTURES: fixture ? '1' : '0',
      ORBIT_HOME: data, ORBIT_OUTSIDE_WATCH: '0', ORBIT_USAGE: '0',
      CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'),
    },
  })
  child = running
  let stdout = ''
  let stderr = ''
  let spawnError: Error | undefined
  running.stdout.on('data', (chunk) => { stdout = (stdout + chunk).slice(-12_000) })
  running.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-12_000) })
  running.once('error', (error) => { spawnError = error })

  // A local run may pause for native Keychain authorization before opening its window.
  const until = Date.now() + (approval === 'local' ? 60_000 : 30_000)
  async function waitForStartup<T>(read: () => T | undefined, stage: string): Promise<T> {
    while (Date.now() < until) {
      if (spawnError) throw spawnError
      if (running.exitCode !== null || running.signalCode !== null) {
        throw new Error('Packaged Orbit exited while waiting for ' + stage + ' (' + (running.exitCode ?? running.signalCode) + ')')
      }
      const value = read()
      if (value !== undefined) return value
      await delay(100)
    }
    throw new Error('Packaged Orbit did not reach ' + stage + ' before the startup deadline')
  }

  const safeOutput = (value: string) => value
    .replaceAll(root, '<disposable profile>')
    .replaceAll(accountHome, '<account home>')
    .replaceAll(encodeURI(accountHome), '<account home>')
    .replace(/ws:\/\/127\.0\.0\.1:[^\s]+/g, '<loopback automation endpoint>')
  try {
    const endpoint = await waitForStartup(() => /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/.exec(stderr + stdout)?.[1], 'the loopback automation endpoint')
    browser = await chromium.connectOverCDP(endpoint, { timeout: Math.max(1, Math.min(10_000, until - Date.now())) })
    const page = await waitForStartup(
      () => browser?.contexts().flatMap(context => context.pages()).find(target => target.url().startsWith('file:')),
      'the renderer window',
    )
    page.setDefaultTimeout(8_000)
    page.on('pageerror', error => console.error(safeOutput(error.message)))
    await Promise.race([
      page.getByRole('button', { name: 'Settings', exact: true }).waitFor({ timeout: Math.max(1, until - Date.now()) }),
      new Promise<never>((_, reject) => {
        running.once('exit', (code, signal) => reject(new Error('Packaged Orbit exited before the renderer was ready (' + (code ?? signal) + ')')))
      }),
    ])
    return page
  } catch (error) {
    if (stdout.trim()) console.error('Packaged Orbit stdout:\n' + safeOutput(stdout.trim()))
    if (stderr.trim()) console.error('Packaged Orbit stderr:\n' + safeOutput(stderr.trim()))
    throw error
  }
}

async function stop() {
  const running = child
  child = undefined
  if (running?.pid !== undefined && running.exitCode === null && running.signalCode === null) {
    const ended = new Promise<void>((done) => running.once('exit', () => done()))
    running.kill('SIGTERM')
    await Promise.race([ended, delay(3000)])
    if (running.exitCode === null && running.signalCode === null) {
      running.kill('SIGKILL')
      await ended
    }
  }
  await browser?.close().catch(() => {})
  browser = undefined
}

const settings = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'Plugins', exact: true }).click()
}
const tab = (page: Page, label: string) => page.getByRole('tablist', { name: 'Navigation', exact: true }).getByRole('tab', { name: label, exact: true })
const button = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true })
async function review(page: Page, url: string, field = 'GitHub release URL') {
  await page.getByRole('textbox', { name: field, exact: true }).fill(url)
  await button(page, privateRun ? 'Review with GitHub CLI' : 'Review release').click()
  if (privateRun && (url === v1 || url === v2)) {
    const expected = releases![url === v1 ? 0 : 1]!
    const review = page.getByRole('region', { name: 'Release review' })
    await review.getByText('GitHub CLI account @' + expected.account!.login + ' on github.com').waitFor({ timeout: 30_000 })
    const publisher = 'Publisher ' + expected.publisher + ' · ' + expected.repository
    if (field === 'GitHub release URL') {
      await review.getByText(publisher + ' · ' + expected.tag, { exact: true }).waitFor()
    } else {
      await review.getByText(publisher, { exact: true }).waitFor()
      await review.getByText('Linear for Orbit ' + expected.tag.slice(1), { exact: true }).waitFor()
    }
  }
}
function trustReview(page: Page) {
  return page.getByRole('region', { name: 'Release review' }).getByRole('heading', { name: /^Trust .+ on this Mac\?$/ })
}

async function waitForApproval(page: Page) {
  const approved = page.getByText(trustStatus, { exact: true })
  const keychainError = page.getByText(keychainUnavailable, { exact: true })
  await approved.or(keychainError).first().waitFor({ timeout: 30_000 })
  if (await keychainError.isVisible()) throw new Error('Orbit could not use macOS Keychain for local approval. Settings showed: ' + keychainUnavailable)
}

function readHomeLink(path = dbPath) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const row = db.prepare('SELECT source,payload FROM plugin_records WHERE workspace=? AND account=?').get(uuid(1), uuid(2))
    assert(row)
    const card = publicRef(String(row.source), sessionCardKey('claude', ids[1]!, ids[1]!))
    return (JSON.parse(String(row.payload)) as Records).book.entries[card]
  } finally { db.close() }
}

async function install(page: Page, step: 'initialApproval' | 'reinstallApproval') {
  await trustReview(page).waitFor()
  confirmations[step]++
  await button(page, installApproval).click()
  await waitForApproval(page)
  await page.getByText(/1\.0\.0 · Enabled/).waitFor()
}

async function expectNoApproval(page: Page) {
  confirmations.repeatApproval += await trustReview(page).count()
  assert.equal(confirmations.repeatApproval, 0)
}

async function expectNoProjects(page: Page) {
  await tab(page, 'Home').click()
  await button(page, 'Open ' + names[1]!).waitFor()
  await tab(page, 'Projects').waitFor({ state: 'detached' })
  assert.equal(await button(page, 'Linear ticket ENG-10, In Progress').count(), 0)
  assert.equal(browser?.contexts().flatMap(context => context.pages())
    .filter(view => view.url().startsWith('orbit-plugin://')).length, 0)
}

async function openProjects(page: Page) {
  await tab(page, 'Projects').click()
  const view = await guest(/Offline activity/)
  await view.getByRole('button', { name: /Synthetic conversation B/ }).first().waitFor()
  await expectNoApproval(page)
  return view
}

async function guest(pattern: RegExp): Promise<Page> {
  for (let i = 0; i < 140; i++) {
    const guests = browser?.contexts().flatMap((context) => context.pages()).filter((page) => page.url().startsWith('orbit-plugin://')) ?? []
    for (const page of guests) {
      const text = await page.locator('body').textContent({ timeout: 100 }).catch(() => '')
      if (pattern.test(text ?? '')) return page
    }
    await delay(100)
  }
  throw new Error('Expected guest view was not observed')
}

async function check(name: string, work: () => Promise<unknown>) {
  try {
    await work()
    console.log('PASS',name)
    checks[name] = 'pass'
  } catch (error) {
    checks[name] = 'fail'
    console.error(`Failed check: ${name}`)
    throw error
  }
}

async function verifySend(page: Page, issue: boolean) {
  await button(page,'View context').click()
  await page.locator('pre').filter({hasText:issue?'Check the reference':'Read-only test brief'}).waitFor()
  const draft = page.locator('textarea:visible').last()
  assert.equal(await draft.inputValue(),'')
  await draft.fill('Synthetic launch test')
  const db=new DatabaseSync(dbPath,{readOnly:true})
  try {
    const count = () => db.prepare('SELECT count(*) AS n FROM runs').get()!.n
    assert.equal(count(),initialRuns)
    await page.getByRole('button',{name:/^Send( with available context)?$/}).last().click()
    for(let retry=0;retry<80 && count()===initialRuns;retry++) await delay(100)
    assert.equal(count(),initialRuns+1)
    const row=db.prepare('SELECT l.*, r.provider FROM plugin_origins o JOIN linear_session_links l USING(run_id) JOIN runs r ON r.id=o.run_id WHERE r.instruction=?').get('Synthetic launch test')
    assert.equal(row?.[issue?'issue_id':'project_id'],uuid(issue?4:3))
    if(!issue) assert.equal(row?.provider,'codex')
  } finally {db.close()}
}

async function interactiveSample() {
  const bytes = execFileSync('zip', ['-Xq', '-', 'manifest.json', 'view.js'], {
    cwd: 'tests/fixtures/plugins/interactive',
  })
  digests.push(digestOf(bytes))
  writeFileSync(join(root, 'v1.0.0.zip'), bytes)
  const page = await start()
  await check('install the independent composer sample', async () => {
    await settings(page)
    await review(page, v1!)
    await install(page, 'initialApproval')
    await button(page, 'Back').click()
    await tab(page, 'Projects').click()
  })
  await check('guest cannot supply instructions or send and explicit Send commits one project run', async () => {
    const app = await guest(/Review custom draft/)
    await button(app, 'Review custom draft').click()
    await verifySend(page, false)
  })
}

async function run() {
  seed()
  mkdirSync(backup,{mode:0o700})
  copyFileSync(dbPath,join(backup,'orbit.db'))
  if (approval === 'signed') writeTestProfileTrust(join(paths.data, 'connector-trust'))
  const stub = resolve('scripts/projects-codex-fixture.mjs')
  writeFileSync(join(root,'bin','codex'), '#!/bin/sh\nexec "' + process.execPath + '" "' + stub + '" "$@"\n',{mode:0o700})
  if (fixture && process.env['ORBIT_PROJECTS_SAMPLE'] === '1') return interactiveSample()
  if (privateRun) prepareCli()
  if (fixture) {
    assert(fixtureArchiveDir)
    for (const version of versions) {
      const bytes = readFileSync(join(fixtureArchiveDir,'v'+version,'orbit-plugin.zip'))
      digests.push(digestOf(bytes))
      writeFileSync(join(root,'v'+version+'.zip'),bytes)
    }
  } else {
    releases = await Promise.all([v1!,v2!].map(url => new GitHubPlugins().inspect(url,AbortSignal.timeout(30000),privateRun?'private':'public')))
    digests.push(...releases.map(r=>r.digest))
  }
  assert.notEqual(digests[0],digests[1])
  let page = await start()
  await check('approved install and navigation',async()=>{
    await settings(page)
    await review(page,v1!)
    await install(page, 'initialApproval')
    if (profile !== 'fresh') {
      await button(page,'Disable').click()
      await page.getByText(/Disabled/).waitFor()
      const source = await page.evaluate(async () => (await window.orbit.plugins.list())[0]!.source)
      await stop()
      writeFileSync(join(paths.data,'.orbit-migration.json'), JSON.stringify({source}))
      const convert = (flag: string) => JSON.parse(execFileSync(process.execPath,
        ['--experimental-transform-types','--import','./scripts/ts-resolve.mjs','tools/migrate/cli.ts',flag,backup,paths.data],
        {encoding:'utf8'}))
      const plan = convert('--dry-run')
      assert.equal(plan.conflicts,0)
      assert.equal(plan.accounts[0].edits,1)
      assert.equal(plan.accounts[0].origins,1)
      const applied = convert('--apply')
      assert(applied.inserted>0)
      const after = convert('--dry-run')
      assert.equal(after.originalProfileHash,plan.originalProfileHash)
      assert.equal(after.accounts[0].destinations,plan.accounts[0].destinations)
      assert.equal(after.accounts[0].status,'exact')
      page = await start()
      await settings(page)
      await button(page,'Enable').click()
      await page.getByText(/1\.0\.0 · Enabled/).waitFor()
      checks['offline conversion and idempotence']='pass'
    }
    await button(page,'Back').click()
    await tab(page,'Projects').click()
    assert.equal(await tab(page,'Linear').count(),0)
  })
  let app = await guest(/Projects/)
  app.setDefaultTimeout(8000)
  await check('pin and load issue',async()=>{
    if (profile !== 'converted') {
      await button(app,'Choose projects').click()
      const choice=app.getByRole('option',{name:/Integration demo/})
      await choice.waitFor()
      assert.equal(await choice.getByLabel('Pinned').count(),0)
      await choice.click()
    }
    await app.getByText('Offline activity',{exact:true}).first().waitFor()
    await app.getByRole('button',{name:/Synthetic conversation A/}).first().waitFor()
  })
  await check('trusted issue composer',async()=>{
    await button(app,'Start session on ENG-10').click()
    await button(page,'View context').click()
    await page.getByText(/Check the reference/).first().waitFor()
    await button(page,'Close').last().click()
  })
  await check('trusted project composer',async()=>{
    await button(app,'New session in Integration demo').click()
    await button(page,'View context').click()
    await page.locator('pre').filter({hasText:'Read-only test brief'}).waitFor()
    await button(page,'Close').last().click()
  })
  if (extended) await check('live waiting child while unfocused and one placement per family',async()=>{
    const cdp = await app.context().newCDPSession(app)
    await cdp.send('Emulation.setFocusEmulationEnabled',{enabled:false})
    const other = await chromium.launch({headless:false,args:['--window-size=280,180','--window-position=0,0'],executablePath:process.env['ORBIT_FOCUS_BROWSER']})
    try {
      const blank = await other.newPage({viewport:null})
      await blank.setContent('<title>Orbit acceptance</title><p>Focus check</p>')
      await blank.bringToFront()
      // Playwright emulates DOM focus in each target. Ask macOS which process actually holds focus.
      const focused = () => {
        const front = execFileSync('/usr/bin/lsappinfo',['front'],{encoding:'utf8'}).trim()
        const info = execFileSync('/usr/bin/lsappinfo',['info','-only','pid',front],{encoding:'utf8'})
        const active = Number(info.match(/(?:pid|PID)"?\s*=\s*(\d+)/)?.[1])
        if (!active) throw new Error('OS did not report focused process ID')
        return !!child?.pid && active !== child.pid
      }
      for(let i=0;i<12 && !focused();i++) await delay(100)
      const unfocused = focused()
      console.log('Orbit in background:', unfocused)
      assert(await app.evaluate(() => !document.hidden))
      const db = new DatabaseSync(dbPath)
      try {
        const now = Date.now()
        db.prepare('UPDATE runs SET waits_on_you_at=?,last_event_at=?,ended_at=? WHERE id=?').run(now,now,now,childId)
      } finally {db.close()}
      await app.getByRole('button',{name:/Synthetic conversation A.*Needs you.*Waiting for review/}).waitFor()
      assert.equal(await app.locator('[data-session-ref]').count(),1)
      assert.equal(await app.locator('article[data-activity=waiting]').count(),1)
      assert(unfocused && focused() && await app.evaluate(() => !document.hidden))
    } finally {await other.close(); await cdp.detach()}
  })
  await check('open and return to Projects',async()=>{
    const card = app.locator('[data-session-ref]').first()
    const ref = await card.getAttribute('data-session-ref')
    await card.click()
    await page.waitForFunction(async (id) => await window.orbit.settings.get('ui.selected') === 'session:run:' + id, extended ? childId : ids[0])
    await page.getByRole('button',{name:/Back to Projects|^Projects$/}).first().click()
    app=await guest(/Offline activity/)
    if (extended) {
      const db = new DatabaseSync(dbPath,{readOnly:true})
      try {
        const saved = JSON.parse(String(db.prepare('SELECT payload FROM plugin_records').get()!.payload))
        assert.equal(saved.anchor?.ref,ref)
      } finally {db.close()}
      await app.waitForFunction(key => document.activeElement?.getAttribute('data-session-ref') === key,ref,{timeout:5000})
      checks['waiting child opens and Back focuses original root']='pass'
    }
  })
  await check('Home link editor',async()=>{
    await tab(page,'Home').click()
    await page.getByRole('button',{name:/Link to Linear for Synthetic conversation B/}).first().click()
    app=await guest(/Link to Linear|Search Linear/)
    const editor=app.getByRole('dialog')
    await editor.getByRole('button',{name:'Issue',exact:true}).click()
    await editor.getByRole('combobox').fill('10')
    await editor.getByRole('option',{name:/Offline activity/}).first().click()
    await editor.getByRole('button',{name:'Save',exact:true}).click()
    await page.getByRole('button',{name:/Manage Linear links for Synthetic conversation B/}).waitFor()
  })
  await check('Home reference status on keyboard focus and hover, native badge and saved title', async()=>{
    const chip = page.getByRole('listitem',{name:names[0],exact:true})
      .getByRole('button',{name:'Linear ticket ENG-10, In Progress',exact:true})
    await chip.waitFor()
    await button(page,'Open ENG-10 Synthetic conversation A in Claude').focus()
    // The waiting-child row adds a focusable action ahead of the ticket.
    for (let step=0;step<5 && !(await chip.evaluate(node => document.activeElement === node));step++) {
      await page.keyboard.press('Tab')
    }
    assert(await chip.evaluate(node => document.activeElement === node))
    const status = page.getByText('In Progress',{exact:true}).last()
    await status.waitFor({timeout:3000})
    assert.equal(await chip.locator('svg').count(),1)
    await page.keyboard.press('Tab')
    await status.waitFor({state:'hidden'})
    await chip.hover()
    await status.waitFor({timeout:3000})
    await button(page,'Linear ticket FIX-595, Todo').first().waitFor()
    const db = new DatabaseSync(dbPath,{readOnly:true})
    try {
      assert.equal(db.prepare('SELECT title FROM runs WHERE id=?').get(ids[0]!)?.title,names[0])
    } finally {db.close()}
  })
  if (extended) await check('direct project correction renders a verified Home label',async()=>{
    await button(page,'Manage Linear links for Synthetic conversation B').click()
    app=await guest(/Link to Linear/)
    const editor = app.getByRole('dialog')
    await button(app,'Project').click()
    await editor.getByRole('combobox').fill('Integration demo')
    await editor.getByRole('option',{name:/Integration demo/}).click()
    await button(app,'Save').click()
    await button(page,'Manage Linear links for Synthetic conversation B').waitFor()
    const corrected = page.getByRole('listitem',{name:names[1],exact:true})
    assert.match(await corrected.innerText(),/Integration demo · /)
    assert.equal(await button(page,'Linear ticket ENG-10, In Progress').count(),1)
  })
  // Home badges are populated by a live Projects view. The link itself is persisted.
  const savedLink = readHomeLink()
  assert(savedLink)
  assert.equal(savedLink.primary, extended ? null : uuid(4))
  assert.equal(savedLink.directProjectId, extended ? uuid(3) : null)
  if (approval === 'local') await check('copied approved profile requires its own approval', async () => {
    await stop()
    const copy = makeProfile()
    try {
      cpSync(paths.data, copy.data, { recursive: true })
      cpSync(join(root, 'bin'), join(copy.root, 'bin'), { recursive: true })
      assert.deepEqual(readHomeLink(join(copy.data, 'orbit.db')), savedLink)
      const copied = await start(copy)
      await settings(copied)
      await copied.getByText('Connector approval required', { exact: true }).waitFor()
      await copied.getByText('Orbit profile changed.', { exact: true }).waitFor()
      await copied.getByText(/1\.0\.0 · Enabled/).waitFor()
      await button(copied, 'Back').click()
      await expectNoProjects(copied)
    } finally {
      await stop()
      rmSync(copy.root, { recursive: true, force: true })
    }
  })
  await check('restart restores approval and links without consent', async () => {
    await stop()
    page = await start()
    await settings(page)
    await page.getByText(/1\.0\.0 · Enabled/).waitFor()
    await waitForApproval(page)
    await expectNoApproval(page)
    await button(page, 'Back').click()
    app = await openProjects(page)
    assert.deepEqual(readHomeLink(), savedLink)
  })
  await check('independent update in light rail layout',async()=>{
    await button(page,'Settings').click()
    await page.getByRole('radio',{name:'Left',exact:true}).click()
    await page.getByRole('tab',{name:'Appearance',exact:true}).click()
    await page.getByRole('radio',{name:'Light',exact:true}).click()
    await page.getByRole('tab',{name:'Plugins',exact:true}).click()
    await button(page,'Update').click()
    await review(page,v2!,'GitHub release URL for Linear for Orbit')
    await button(page,'Confirm update').waitFor()
    await expectNoApproval(page)
    assert.equal(await button(page, 'Trust and install').count(), 0)
    assert.equal(await button(page, 'Install with signed approval').count(), 0)
    confirmations.update++
    await button(page,'Confirm update').click()
    await page.getByText(/1\.1\.0 · Enabled/).waitFor({timeout:30000})
    await waitForApproval(page)
    await button(page,'Back').click()
    await tab(page,'Projects').click()
    app=await guest(/Offline activity/)
    await app.locator('.session-context').first().waitFor({timeout:8000})
    assert.equal(await app.locator('[data-session-ref]').count(),2)
    assert.deepEqual(readHomeLink(), savedLink)
  })
  if (extended) await check('manual correction survives the plugin-only update', async()=>{
    await button(app,'Project sessions').waitFor()
    const row = app.getByRole('button',{name:/^Synthetic conversation B ·/})
    assert.equal(await row.count(),1)
    assert.equal(await row.locator('xpath=ancestor::*[@data-issue-id]').count(),0)
    await app.getByRole('button',{name:/Synthetic conversation A.*Needs you.*Waiting for review/}).waitFor()
  })
  const sendTarget = process.env['ORBIT_PROJECTS_SEND']
  if (sendTarget) {
    assert(sendTarget === 'issue' || sendTarget === 'project')
    await check('explicit '+sendTarget+' Send commits one linked run with a stub provider',async()=>{
      const issue = sendTarget === 'issue'
      await button(app,issue ? 'Start session on ENG-10' : 'New session in Integration demo').click()
      await verifySend(page, issue)
      await tab(page,'Home').click()
      await tab(page,'Projects').click()
      app=await guest(/Offline activity/)
    })
  }
  if (process.env['ORBIT_PROJECTS_PAUSE_READ'] === '1') await check('disable during a pending read drops the view and stale controls',async()=>{
    writeFileSync(join(root,'hold-read'),'yes')
    await app.getByRole('button',{name:/Refresh|Sync now/}).first().click()
    for (let n=0;n<120 && !existsSync(join(root,'read-started'));n++) await delay(50)
    assert(existsSync(join(root,'read-started')))
    const setEnabled = (enabled:boolean) => page.evaluate(async value => {
      const [plugin] = await window.orbit.plugins.list()
      return (await window.orbit.plugins.setEnabled(plugin!.source.pluginId,value))[0]?.enabled
    },enabled)
    assert.equal(await setEnabled(false),false)
    writeFileSync(join(root,'release-read'),'yes')
    await tab(page,'Projects').waitFor({state:'detached'})
    await button(page,'Open '+names[1]!).waitFor()
    await button(page,'Linear ticket FIX-595, Todo').first().waitFor()
    assert.equal(await button(page,'Linear ticket ENG-10, In Progress').count(),0)
    assert.equal(await setEnabled(true),true)
    await tab(page,'Projects').click()
    app=await guest(/Offline activity/)
    assert.equal(await tab(page,'Projects').count(),1)
    await app.getByRole('button',{name:/Synthetic conversation B/}).first().waitFor()
  })
  await check('rollback, disable and re-enable preserve approval and links', async () => {
    await settings(page)
    await button(page, 'Roll back to 1.0.0').click()
    await page.getByText(/1\.0\.0 · Enabled/).waitFor()
    await waitForApproval(page)
    await expectNoApproval(page)
    await button(page, 'Back').click()
    app = await openProjects(page)
    assert.deepEqual(readHomeLink(), savedLink)

    await settings(page)
    await button(page, 'Disable').click()
    await page.getByText(/1\.0\.0 · Disabled/).waitFor()
    await waitForApproval(page)
    await button(page, 'Back').click()
    await expectNoProjects(page)
    await settings(page)
    await button(page, 'Enable').click()
    await page.getByText(/1\.0\.0 · Enabled/).waitFor()
    await waitForApproval(page)
    await expectNoApproval(page)
    await button(page, 'Back').click()
    app = await openProjects(page)
    assert.deepEqual(readHomeLink(), savedLink)
  })
  await check('revocation denies access immediately and after restart', async () => {
    await settings(page)
    await button(page, 'Revoke trust').click()
    await page.getByText('Trust revoked', { exact: true }).waitFor()
    await button(page, 'Back').click()
    await expectNoProjects(page)
    await stop()
    page = await start()
    await settings(page)
    await page.getByText('Trust revoked', { exact: true }).waitFor()
    await button(page, 'Back').click()
    await expectNoProjects(page)
    assert.deepEqual(readHomeLink(), savedLink)
  })
  await check('explicit reapproval restores access and links', async () => {
    await settings(page)
    await button(page, 'Trust on this Mac').click()
    await trustReview(page).waitFor()
    confirmations.reapproval++
    const review = page.getByRole('region', { name: 'Release review' })
    await review.getByRole('button', { name: approval === 'local' ? 'Trust on this Mac' : 'Use signed approval', exact: true }).click()
    await waitForApproval(page)
    await button(page, 'Back').click()
    app = await openProjects(page)
    assert.deepEqual(readHomeLink(), savedLink)
  })
  await check('account switch revokes old results',async()=>{
    writeFileSync(join(root,'switched'),'yes')
    await app.getByRole('button',{name:/Refresh|Sync now/}).first().click({timeout:5000})
    await app.getByText(/Linear access is unavailable/).waitFor({timeout:8000})
    assert.equal(await app.getByText('Offline activity').count(),0)
  })
  await check('removal preserves conversations',async()=>{
    await settings(page)
    const readRecords = (retained = false) => {
      const db = new DatabaseSync(dbPath,{readOnly:true})
      try {
        const prefix = retained ? 'plugin_retained_' : 'plugin_'
        return ['records','origins'].map(table => db.prepare('SELECT * FROM '+prefix+table+' ORDER BY 1,2,3').all())
      } finally { db.close() }
    }
    const saved = readRecords()
    assert(saved[0]!.length > 0)
    await button(page,'Remove').click()
    await button(page,'Remove and keep data').click()
    await page.getByText('No plugins installed.').waitFor()
    assert.deepEqual(readRecords(),[[],[]])
    assert.deepEqual(readRecords(true),saved)
    await review(page,v1!)
    await install(page, 'reinstallApproval')
    assert.deepEqual(readRecords(),saved)
    assert.deepEqual(readRecords(true),[[],[]])
    checks['retention and reinstall after fresh consent']='pass'
    await button(page,'Remove').click()
    await button(page,'Remove and erase data').click()
    await page.getByText('No plugins installed.').waitFor()
    assert.deepEqual(readRecords(),[[],[]])
    assert.deepEqual(readRecords(true),[[],[]])
    await button(page,'Back').click()
    await button(page,'Open '+names[1]!).waitFor()
    const db=new DatabaseSync(dbPath,{readOnly:true})
    try {
      assert.equal(db.prepare('SELECT count(*) AS n FROM runs').get()!.n,initialRuns+(sendTarget?1:0))
      assert.equal(db.prepare('SELECT count(*) AS n FROM linear_tickets').get()!.n,1)
      assert.equal(db.prepare('SELECT count(*) AS n FROM plugin_records').get()!.n,0)
    } finally {db.close()}
  })
}
let passed=false
try {
  await run()
  const sample = fixture && process.env['ORBIT_PROJECTS_SAMPLE'] === '1'
  assert.deepEqual(confirmations, {
    initialApproval: 1, repeatApproval: 0, update: sample ? 0 : 1, reapproval: sample ? 0 : 1, reinstallApproval: sample ? 0 : 1,
  })
  passed=true
} catch(error) {
  for(const page of browser?.contexts().flatMap(c=>c.pages()) ?? []) {
    console.error(await page.locator('body').innerText({timeout:750}).then(s=>s.slice(0,900)).catch(()=>''))
    console.error(await page.locator('button:visible').evaluateAll(nodes=>nodes.slice(0,45).map(n=>n.getAttribute('aria-label') || n.textContent)).catch(()=>[]))
  }
  throw error
} finally {
  await stop()
  const after=digestOf(readFileSync(binary))
  writeFileSync(reportPath, JSON.stringify({revision,mode,profile,approval,passed:passed && before===after,executableBefore:before,executableAfter:after,digests,confirmations,checks},null,2))
  console.log(reportPath)
  rmSync(root,{recursive:true,force:true})
  assert.equal(before,after)
}
