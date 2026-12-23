import { readFile } from 'node:fs/promises'

// client.js is the browser module loaded through window.__ModuleLoader__, so a
// tiny loader stub is enough to exercise its registrations and pure state
// machine without a browser or React renderer.
let loaded
const React = {
  createElement: (type, props) => typeof type === 'function' ? type(props) : { type, props },
  useState: (value) => [value, () => {}],
}
globalThis.window = {
  __ModuleLoader__: {
    load: (definition) => { loaded = definition },
  },
}
new Function('window', await readFile(new URL('../client.js', import.meta.url), 'utf8'))(globalThis.window)

const module = loaded.factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})

const registrations = []
const definitions = []
const ctx = {
  slots: {
    inject: (_name, callback) => callback(),
    register: (options, component) => {
      registrations.push({ options, component })
      return { options, component }
    },
  },
  uiConversation: {
    events: {
      register: (definition) => {
        definitions.push(definition)
        return () => {}
      },
    },
  },
}
module.apply(ctx)

let pass = 0, fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name) }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}

// --- registrations ---------------------------------------------------------
ok('asks for the conversation service', module.inject.includes('uiConversation'), module.inject.join(','))
const chatNode = registrations.find((entry) => entry.options.name === 'conversation.chat.node')
const toolView = registrations.find((entry) => entry.options.name === 'tool.call.toolview')
const stageChip = registrations.find((entry) => entry.options.name === 'conversation.input.left')
ok('registers the decision Chat row', chatNode?.options.key === 'matt-flow-decision', JSON.stringify(chatNode?.options))
ok('keeps a compact flow_ask tool row', toolView?.options.key === 'flow_ask', JSON.stringify(toolView?.options))
ok('keeps the stage chip', stageChip?.options.id === 'matt-flow-stage', JSON.stringify(stageChip?.options))

// --- conversation definition ------------------------------------------------
const decision = definitions.find((definition) => definition.kind === 'matt-flow-decision')
ok('registers the decision node definition', decision !== undefined)
ok('shoots at the chat target', decision?.target === 'chat')

const questions = [
  { id: 'scope', title: '交付范围', options: [{ label: 'A) 全部', description: '改 test/stg' }, { label: 'B) 仅仓库' }] },
  { id: 'local', title: '本地配置', options: [{ label: 'A) 只留 dev' }, { label: 'B) 保留 dev 与 test' }] },
]
const event = {
  type: 'tool/call',
  seq: 492,
  time: 1,
  data: { turn: 2, step: 37, callId: 'call-1', name: 'flow_ask', arguments: JSON.stringify({ feature: 'demo', questions }) },
}
ok('matches only flow_ask tool calls', decision.match(event)?.id === 'call-1'
  && decision.match(event)?.role === 'start'
  && decision.match({ type: 'tool/call', data: { callId: 'c2', name: 'read', arguments: '{}' } }) === null
  && decision.match({ type: 'tool/result', data: { message: { source: { callId: 'call-1' } } } }) === null)

const startMatch = { event, location: { kind: 'step' }, role: 'start' }
const state = decision.start({}, startMatch)
ok('parses questions from the tool arguments', state.feature === 'demo'
  && state.questions.length === 2
  && state.questions[0].options[0].label === 'A) 全部', JSON.stringify(state))

const viewNode = decision.buildViewNode({
  key: '12:matt-flow-decisioncall-1',
  id: 'call-1',
  state,
  start: startMatch,
})
ok('renders outside the folded process group', viewNode?.groupTree === 'turn' && viewNode?.visibility === 'visible', JSON.stringify(viewNode))
ok('renders a Chat row of its own kind', viewNode?.kind === 'matt-flow-decision'
  && viewNode?.target === 'chat'
  && viewNode?.anchorSeq === 492
  && viewNode?.data.feature === 'demo'
  && viewNode?.data.questions.length === 2)
ok('hides malformed calls instead of inventing a card', decision.buildViewNode({
  key: 'k', id: 'call-2', state: decision.start({}, { ...startMatch, event: { ...event, data: { ...event.data, arguments: 'not-json' } } }), start: startMatch,
}) === null)

// --- rendered Chat row -------------------------------------------------------
const inputActions = { setDraft: () => {}, submit: () => {} }
const cardProps = (nodes) => ({
  node: { data: { feature: 'demo', questions }, anchorSeq: 492 },
  inputActions,
  useChat: (select) => select({ legacy: { nodes } }),
})
ok('renders the card while no human reply follows the call',
  chatNode.component(cardProps([{ kind: 'user', seq: 100 }, { kind: 'assistant', seq: 500 }])) !== null)
ok('hides the card once a later user message exists',
  chatNode.component(cardProps([{ kind: 'user', seq: 509 }])) === null)
ok('a later steering message also dismisses the card',
  chatNode.component(cardProps([{ kind: 'steering', seq: 493 }])) === null)
ok('an earlier user message does not dismiss the card',
  chatNode.component(cardProps([{ kind: 'user', seq: 491 }])) !== null)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
