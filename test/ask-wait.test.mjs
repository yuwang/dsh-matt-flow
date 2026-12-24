import { apply } from '../index.js'

const defs = []
const guards = []
let projectionDef = null
const states = new Map()

const toolsService = {
  register: (definition) => {
    defs.push(definition)
    return () => {}
  },
  guard: (guard) => {
    guards.push(guard)
    return () => {}
  },
}

const sessionProjections = {
  register: (definition) => {
    projectionDef = definition
    return () => {}
  },
  snapshot: (session) => {
    const state = states.get(session.id)
    return { asOfSeq: -1, values: { 'matt-flow': state === undefined ? undefined : projectionDef.wire.view(state) } }
  },
}

const ctx = {
  get: (key) => (key === 'tools' ? toolsService : key === 'sessionProjections' ? sessionProjections : undefined),
  effect: (fn) => fn(),
}
apply(ctx, {})

let pass = 0, fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name) }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}

const askTool = defs.find((definition) => definition.name === 'flow_ask')
const guard = guards[0]
const goodQuestions = [
  { id: 'split', title: '怎么切分？', options: [{ label: 'A) 两张' }, { label: 'B) 三张' }] },
]

ok('flow_ask is registered', askTool !== undefined)
ok('the wait guard is registered', typeof guard === 'function')

// --- terminal tool result --------------------------------------------------
let concluded = 0
await askTool.execute(
  { feature: 'wait-test', questions: goodQuestions },
  { agent: { id: 'session-test' }, callId: 'ask-conclude', concludeTurn: () => { concluded += 1 } },
)
ok('flow_ask asks the harness to conclude the turn', concluded === 1)

// --- projection fold -------------------------------------------------------
const call = (name, callId) => ({ type: 'tool/call', data: { name, callId } })
const result = (callId, isError = false) => ({
  type: 'tool/result',
  data: { message: { toolCallId: callId, isError, content: [] } },
})
const human = { type: 'user/message', data: { source: { kind: 'user' } } }
const timeContext = { type: 'user/message', data: { source: { kind: 'time-context' } } }
const fold = (events, start = projectionDef.init()) =>
  events.reduce((state, event) => projectionDef.apply(state, event), start)

const flowEvents = [
  call('flow_stage', 'fs1'),
  {
    type: 'tool/result',
    data: {
      meta: { tool: 'flow_stage', feature: 'wait-test', stage: 'tickets', gates: [] },
      message: { toolCallId: 'fs1', content: [] },
    },
  },
]

let waiting = fold([...flowEvents, call('flow_ask', 'a1')])
ok('a flow_ask call marks the turn as waiting',
  waiting.awaitingReply === true && waiting.pendingAskCallId === 'a1')
ok('the waiting view carries the flag', projectionDef.wire.view(waiting).awaitingReply === true)

let afterTime = projectionDef.apply(waiting, timeContext)
ok('a time-context message does not release the wait', afterTime.awaitingReply === true)

let afterResult = projectionDef.apply(waiting, result('a1'))
ok('a successful result stays waiting for the human',
  afterResult.awaitingReply === true && afterResult.pendingAskCallId === null)

const afterHuman = projectionDef.apply(afterResult, human)
ok('a human message releases the wait', afterHuman.awaitingReply === false)
ok('the released view keeps the flow reference', projectionDef.wire.view(afterHuman) === afterHuman.flow)

let failed = fold([call('flow_ask', 'a2'), result('a2', true)])
ok('a failed flow_ask does not hold the turn', failed.awaitingReply === false)

// --- guard -----------------------------------------------------------------
const session = { id: 'session-test', cwd: '/' }
states.set(session.id, waiting)
const denied = guard({ name: 'bash', agent: { session } })
ok('another tool is denied while the card waits', typeof denied === 'string' && denied.includes('waiting'), String(denied))
ok('flow_ask itself stays available', guard({ name: 'flow_ask', agent: { session } }) === undefined)
ok('a missing session cannot be judged', guard({ name: 'bash', agent: {} }) === undefined)

states.set(session.id, afterHuman)
ok('tools resume after the human answers', guard({ name: 'bash', agent: { session } }) === undefined)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
