// A new Matt Flow session must not be able to write code before its stage
// exists: the progress chip comes from the projection flow_stage creates.
import { apply } from '../index.js'

const defs = []
const guards = []
let projectionDef = null
const views = new Map()
const presets = new Map()

const ctx = {
  get(key) {
    if (key === 'tools') {
      return {
        register: (definition) => { defs.push(definition); return () => {} },
        guard: (guard) => { guards.push(guard); return () => {} },
      }
    }
    if (key === 'sessionProjections') {
      return {
        register: (definition) => { projectionDef = definition; return () => {} },
        getProjections: (session) => ({
          values: views.has(session.id) ? { 'matt-flow': views.get(session.id) } : {},
        }),
      }
    }
    if (key === 'agentPresets') {
      return { presetForSession: (session) => presets.get(session.id) ?? null }
    }
    return undefined
  },
  effect: (fn) => fn(),
}
apply(ctx, {})

let pass = 0, fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name) }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
const check = (name, session) => guards
  .map((guard) => guard({ name, agent: { session } }))
  .filter((reason) => reason !== undefined)

const matt = { id: 'session-matt' }
const standard = { id: 'session-standard' }
presets.set(matt.id, 'matt-flow')
presets.set(standard.id, 'standard')

ok('two guards are registered', guards.length === 2, String(guards.length))
ok('flow_stage is the first tool after a fresh session', check('flow_stage', matt).length === 0)
ok('flow_skills is also allowed before the state exists', check('flow_skills', matt).length === 0)

let denied = check('bash', matt)
ok('other tools are refused while the preset session has no phase',
  denied.length === 1 && denied[0].includes('flow_stage'), JSON.stringify(denied))
denied = check('edit', matt)
ok('file edits are refused too', denied.length === 1, JSON.stringify(denied))
ok('sessions of other presets are never touched', check('bash', standard).length === 0)
ok('a session with no known preset is left alone', check('bash', { id: 'unknown' }).length === 0)

views.set(matt.id, { feature: 'remediation', stage: 'grill', gates: [] })
ok('once flow_stage has a state, other tools are allowed', check('bash', matt).length === 0)
ok('the guard does not replace the flow_ask wait', check('flow_stage', matt).length === 0)

views.set(matt.id, undefined)
presets.delete(matt.id)
ok('an unreadable preset is not grounds for a refusal', check('bash', matt).length === 0)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
