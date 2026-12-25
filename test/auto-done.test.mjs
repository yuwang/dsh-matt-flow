// 收尾 is not something the model has to remember to advance to: after a step
// settles, every ticket Status: done plus a pushed branch moves the stage.
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const agentsHome = await mkdtemp(join(tmpdir(), 'agents-'))
const skillNames = [
  'ask-matt', 'grilling', 'grill-me', 'grill-with-docs', 'domain-modeling',
  'triage', 'wayfinder', 'to-spec', 'to-tickets', 'implement', 'tdd',
  'code-review', 'codebase-design', 'improve-codebase-architecture',
  'diagnosing-bugs', 'prototype', 'research',
  'pr', 'handoff', 'migrate-to-shoehorn', 'retro', 'wait-what', 'setup-matt-pocock-skills',
  'setup-pre-commit',
]
for (const name of skillNames) {
  await mkdir(join(agentsHome, 'skills', name), { recursive: true })
  await writeFile(join(agentsHome, 'skills', name, 'SKILL.md'), `# ${name}\n`, 'utf8')
}
process.env.DSH_AGENTS_HOME = agentsHome
process.env.DSH_MATT_FLOW_NO_INSTALL = '1'

const { apply } = await import('../index.js')

const defs = []
let projection = null
let state = null
const listeners = []
const ctx = {
  get(key) {
    if (key === 'tools') return { register: (d) => { defs.push(d); return () => {} }, guard: () => () => {} }
    if (key === 'sessionProjections') return {
      register: (definition) => { projection = definition; return () => {} },
      getProjections: () => ({ values: { 'matt-flow': projection.wire.view(state) } }),
    }
    return undefined
  },
  effect: (fn) => fn(),
  on: (name, fn) => { if (name === 'session/event') listeners.push(fn); return () => {} },
}
apply(ctx, {})

const flowTool = defs.find((d) => d.name === 'flow_stage')
let pass = 0, fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name) }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(predicate, ms = 4000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (predicate()) return true
    await sleep(25)
  }
  return false
}

const WORK = await mkdtemp(join(tmpdir(), 'matt-flow-auto-'))
const F = 'auto-flow'
const G = 'behind-flow'
await mkdir(join(WORK, 'docs', 'agents'), { recursive: true })
await writeFile(join(WORK, 'docs', 'agents', 'issue-tracker.md'),
  '# Issue tracker: Local Markdown\n\nIssues and specs live in .scratch/. One directory per feature.\n', 'utf8')
await mkdir(join(WORK, '.scratch', F, 'issues'), { recursive: true })
await writeFile(join(WORK, '.scratch', F, 'issues', '01-one.md'), '# 01\n\n**Status:** ready-for-agent\n', 'utf8')
await writeFile(join(WORK, '.scratch', F, 'issues', '02-two.md'), '# 02\n\nStatus: done\n', 'utf8')
await writeFile(join(WORK, '.scratch', F, 'flow.json'),
  JSON.stringify({ feature: F, stage: 'implement', updatedAt: new Date().toISOString(), history: [] }, null, 2) + '\n', 'utf8')

const git = (...args) => execFileSync('git', ['-C', WORK, ...args], { stdio: 'ignore' })
git('init', '-q')
git('config', 'user.email', 'test@example.com')
git('config', 'user.name', 'Test')
git('add', '-A')
git('commit', '-qm', 'tickets at implement')
const remote = await mkdtemp(join(tmpdir(), 'matt-flow-remote-'))
git('init', '--bare', '-q', remote)
git('remote', 'add', 'origin', remote)
git('push', '-q', '-u', 'origin', 'HEAD')

function implementState(feature) {
  let s = projection.init()
  s = projection.apply(s, { type: 'tool/call', data: { name: 'flow_stage', callId: `c-${feature}` } })
  s = projection.apply(s, {
    type: 'tool/result',
    data: {
      meta: { tool: 'flow_stage', feature, stage: 'implement', gates: [] },
      message: { toolCallId: `c-${feature}`, content: [] },
    },
  })
  return s
}
state = implementState(F)

const appended = []
const session = {
  id: 'auto-session',
  cwd: WORK,
  append(type, data, opts) {
    appended.push({ type, data, opts })
    state = projection.apply(state, { type, data })
    return { type, data }
  },
}
const exec = { agent: { session } }
const fire = async (event = { type: 'step/end', data: {} }) => {
  for (const listener of listeners) listener(session, event)
}

// --- not yet done ----------------------------------------------------------
const blocked = await flowTool.execute({ action: 'status', feature: F }, exec)
const gateBefore = blocked.gates.find((g) => g.stage === 'done')
ok('done gate names the unfinished ticket before anything auto-advances',
  blocked.stage === 'implement' && gateBefore.ready === false && gateBefore.requirement.includes('01-one.md'),
  JSON.stringify(gateBefore))
await fire()
await sleep(250)
ok('a step ending while a ticket is not done leaves the stage alone', appended.length === 0)

// --- all done, but one commit is ahead of upstream -------------------------
await writeFile(join(WORK, '.scratch', F, 'issues', '01-one.md'), '# 01\n\n**Status:** done\n', 'utf8')
git('add', '-A')
git('commit', '-qm', 'all tickets done')
const aheadStatus = await flowTool.execute({ action: 'status', feature: F }, exec)
const gateAhead = aheadStatus.gates.find((g) => g.stage === 'done')
ok('done gate names the unsent commit', gateAhead.ready === false && gateAhead.requirement.includes('没有推送'), JSON.stringify(gateAhead))
await fire()
await sleep(400)
ok('an unpushed commit keeps the stage at implement', appended.length === 0)
const stillImplement = JSON.parse(await readFile(join(WORK, '.scratch', F, 'flow.json'), 'utf8'))
ok('flow.json is still at implement after the unpushed check', stillImplement.stage === 'implement', stillImplement.stage)

// --- push, then the next settled step arrives at done ----------------------
git('push', '-q')
const before = appended.length
await fire()
ok('a step settled after the push triggers the automatic transition', await waitFor(() => appended.length > before))
const auto = appended[before]
ok('the transition appends a context notice from this plugin, not a human message',
  auto && auto.type === 'user/message' && auto.opts?.surfaceOp === 'append'
    && auto.data.source?.kind === 'matt-flow' && auto.data.source?.stage === 'done'
    && auto.data.source?.feature === F && typeof auto.data.content?.[0]?.text === 'string',
  JSON.stringify(auto))
ok('the notice tells the model the stage is already done', auto.data.content[0].text.includes('automatically'))
const disk = JSON.parse(await readFile(join(WORK, '.scratch', F, 'flow.json'), 'utf8'))
ok('flow.json now records done with an automatic history entry',
  disk.stage === 'done' && disk.history.at(-1).from === 'implement' && disk.history.at(-1).to === 'done'
    && disk.history.at(-1).evidence.includes('自动收尾'), JSON.stringify(disk.history.at(-1)))
ok('the projection now renders the stage as done', state.flow.stage === 'done' && state.flow.next === null)
const settled = await flowTool.execute({ action: 'status', feature: F }, exec)
ok('a later status call also reads done', settled.stage === 'done', settled.stage)

// the event is already in force; a further step boundary must not append again
const countAtDone = appended.length
await fire()
await sleep(250)
ok('done is sticky: a later step does not append a second auto-done event', appended.length === countAtDone)

// --- a second feature whose branch is behind one commit --------------------
await mkdir(join(WORK, '.scratch', G, 'issues'), { recursive: true })
await writeFile(join(WORK, '.scratch', G, 'issues', '01-g.md'), '# 01\n\n**Status:** done\n', 'utf8')
await writeFile(join(WORK, '.scratch', G, 'flow.json'),
  JSON.stringify({ feature: G, stage: 'implement', updatedAt: new Date().toISOString(), history: [] }, null, 2) + '\n', 'utf8')
git('add', '-A')
git('commit', '-qm', 'second feature planted')
state = implementState(G)
const beforeG = appended.length
await fire()
await sleep(400)
ok('a feature with an unpushed commit is not auto-closed', appended.length === beforeG)
git('push', '-q')
await fire()
ok('pushing that commit lets the same step boundary auto-close it', await waitFor(() => appended.length > beforeG))
ok('the second notice names the second feature', appended.at(-1)?.data?.source?.feature === G)

// --- a multi-repo feature: the cwd is in sync while the ticket repo is not ---
const H = 'multi-repo-flow'
const REPO = 'svc-a'
const repoDir = join(WORK, REPO)
await mkdir(join(repoDir, 'src'), { recursive: true })
await writeFile(join(repoDir, 'src', 'a.txt'), 'one\n', 'utf8')
const gitRepo = (...args) => execFileSync('git', ['-C', repoDir, ...args], { stdio: 'ignore' })
gitRepo('init', '-q')
gitRepo('config', 'user.email', 'test@example.com')
gitRepo('config', 'user.name', 'Test')
gitRepo('add', '-A')
gitRepo('commit', '-qm', 'repo start')
const repoRemote = await mkdtemp(join(tmpdir(), 'matt-flow-remote-svc-'))
gitRepo('init', '--bare', '-q', repoRemote)
gitRepo('remote', 'add', 'origin', repoRemote)
gitRepo('push', '-q', '-u', 'origin', 'HEAD')

await mkdir(join(WORK, '.scratch', H, 'issues'), { recursive: true })
await writeFile(join(WORK, '.scratch', H, 'issues', '01-a.md'),
  '# 01\n\n**Status:** done\nRepo: svc-a\n', 'utf8')
await writeFile(join(WORK, '.scratch', H, 'flow.json'),
  JSON.stringify({ feature: H, stage: 'implement', updatedAt: new Date().toISOString(), history: [] }, null, 2) + '\n', 'utf8')
state = implementState(H)
const beforeH = appended.length

await writeFile(join(repoDir, 'src', 'a.txt'), 'two\n', 'utf8')
gitRepo('add', '-A')
gitRepo('commit', '-qm', 'feature in the ticket repo')
const multiStatus = await flowTool.execute({ action: 'status', feature: H }, exec)
const multiGate = multiStatus.gates.find((g) => g.stage === 'done')
ok('the done gate checks the repo a ticket names, not just the session cwd',
  multiGate.ready === false && multiGate.requirement.includes('svc-a') && multiGate.requirement.includes('没有推送'),
  JSON.stringify(multiGate))
await fire()
await sleep(400)
ok('a commit only pushed in another repo still blocks the auto transition', appended.length === beforeH)

gitRepo('push', '-q')
await fire()
ok('pushing the ticket repo lets the same step boundary auto-close it',
  await waitFor(() => appended.length > beforeH))
ok('the third notice names the third feature', appended.at(-1)?.data?.source?.feature === H)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
