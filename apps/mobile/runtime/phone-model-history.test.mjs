import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { STOPPED_NOTE, modelHistory } from './phone-model-history.mjs'
import { DIRECT_TURN_HINT, buildSessionDirectEnvelope, mergeDeliveryEnvelopes } from '../../../packages/core/src/local/agent/deliveryEnvelope.ts'

const user = (text) => ({ role: 'user', content: [{ type: 'text', text }], timestamp: 1 })
const reply = (content, stopReason) => ({ role: 'assistant', content, stopReason, model: 'm', timestamp: 2 })
const text = (text) => ({ type: 'text', text })
const call = (id) => ({ type: 'toolCall', id, name: 'look', arguments: {} })
const told = (words) => ({ ...user(words), content: [text(words), text(DIRECT_TURN_HINT)] })
const note = { role: 'user', content: [text(STOPPED_NOTE)], timestamp: 2 }

test('a stopped reply is what was written, then that it was stopped', async () => {
  const [asked, partial, next] = [user('essay'), reply([{ type: 'thinking', thinking: 'plan' }, text('It was dusk'), call('never-ran')], 'aborted'), user('2+2?')]
  assert.deepEqual(await modelHistory([asked, partial, next]), [told('essay'), { ...partial, content: [text('It was dusk')], stopReason: 'stop' }, note, told('2+2?')])
  assert.equal(partial.stopReason, 'aborted')
})
test('stopped before a word, it leaves no empty reply; replies that ended or failed stay as they were', async () => {
  const failed = reply([text('half')], 'error'), done = reply([text('4')], 'stop')
  assert.deepEqual(await modelHistory([user('a'), reply([text('')], 'aborted'), user('b'), reply([], 'aborted'), user('c'), failed, user('d'), done]),
    [told('a'), note, told('b'), note, told('c'), failed, told('d'), done])
})
test('what the owner wrote here says so; what was delivered already says where it came from', async () => {
  const sent = (content) => buildSessionDirectEnvelope({ senderSessionId: randomUUID(), senderTitle: 'Other', messageId: randomUUID(), content, at: 'now' })
  const one = user(sent('a')), batch = user(mergeDeliveryEnvelopes([sent('b'), sent('c')])), asked = user('d')
  assert.deepEqual(await modelHistory([one, batch, asked]), [one, batch, told('d')])
  assert.deepEqual(asked, user('d'))
})

// A provider that writes, calls a tool or waits as each request says, and keeps what it was sent.
async function provider(t) {
  const asked = [], waiting = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      const { messages, model } = JSON.parse(body), said = script.shift()
      asked.push({ model, messages: messages.filter(({ role }) => role !== 'system') })
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
      if (said.call) { send({ role: 'assistant', tool_calls: [{ index: 0, id: said.call, type: 'function', function: { name: 'look', arguments: '{}' } }] }); send({}, 'tool_calls') }
      else { if (said.text) send({ role: 'assistant', content: said.text }); if (!said.hold) send({}, 'stop') }
      if (said.hold) waiting.shift()?.()
      else response.end('data: [DONE]\n\n')
    })
  })
  const script = []
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  return { asked, script, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, held: () => new Promise((resolve) => waiting.push(resolve)) }
}
const here = (words) => ['user', words + DIRECT_TURN_HINT]
const said = ({ messages }) => messages.map(({ role, content, tool_calls }) => [role, tool_calls ? 'call' : typeof content === 'string' ? content : content.map((block) => block.text).join('')])

test('Android: stopped after a tool ran, before a word and inside a tool, the next question on another model gets only itself to answer', async (t) => {
  process.env.GUGU_AGENT_HOME = await mkdtemp(join(tmpdir(), 'phone-stopped-'))
  t.after(() => rm(process.env.GUGU_AGENT_HOME, { recursive: true, force: true }))
  const { runTurn, cancelTurn } = await import('./pi-session.mjs')
  const p = await provider(t), sessionId = randomUUID(), contextEpoch = randomUUID()
  let looked = 0, running = null
  const look = { name: 'look', label: 'Look', description: 'Look', parameters: { type: 'object', properties: {} }, execute: async (_id, _args, signal) => { looked++; if (running) { running(); await new Promise((_, stopped) => signal.addEventListener('abort', () => stopped(new Error('stopped')))) } return { content: [text('dusk at six')], details: {} } } }
  const turn = (prompt, model = 'one') => runTurn({ sessionId, contextEpoch, prompt, model, baseUrl: p.baseUrl, apiKey: 'k' }, { emit() {}, extraTools: [look] })
  const stop = async (prompt, ...steps) => { p.script.push(...steps); const held = p.held(), run = turn(prompt); await held; await new Promise((resolve) => setTimeout(resolve, 50)); cancelTurn(sessionId); assert.equal((await run).status, 'cancelled') }
  await stop('essay', { call: 'c1' }, { text: 'It was dusk', hold: true })
  await stop('poem', { hold: true })
  p.script.push({ call: 'c2' })
  const inTool = new Promise((resolve) => { running = resolve }), third = turn('song')
  await inTool; cancelTurn(sessionId); assert.equal((await third).status, 'cancelled')
  p.script.push({ text: '4' })
  assert.equal((await turn('2+2?', 'two')).text, '4')
  assert.equal(p.asked.at(-1).model, 'two')
  assert.deepEqual(said(p.asked.at(-1)), [here('essay'), ['assistant', 'call'], ['tool', 'dusk at six'], ['assistant', 'It was dusk'], ['user', STOPPED_NOTE], here('poem'), ['user', STOPPED_NOTE],
    here('song'), ['assistant', 'call'], ['tool', 'stopped'], ['user', STOPPED_NOTE], here('2+2?')])
  assert.equal(looked, 2)
})

test('Android: a turn ended for repeating a refused call has failed, and the next question is told nothing of a stop', async (t) => {
  process.env.GUGU_AGENT_HOME = await mkdtemp(join(tmpdir(), 'phone-stopped-'))
  t.after(() => rm(process.env.GUGU_AGENT_HOME, { recursive: true, force: true }))
  const { runTurn } = await import('./pi-session.mjs')
  const p = await provider(t), sessionId = randomUUID(), contextEpoch = randomUUID()
  const look = { name: 'look', label: 'Look', description: 'Look', parameters: { type: 'object', properties: {} }, execute: async () => { throw new Error('refused') } }
  const turn = (prompt) => runTurn({ sessionId, contextEpoch, prompt, model: 'one', baseUrl: p.baseUrl, apiKey: 'k' }, { emit() {}, extraTools: [look] })
  p.script.push({ call: 'c1' }, { call: 'c2' }, { call: 'c3' })
  const ended = await turn('essay')
  assert.equal(ended.status, 'failed'); assert.match(ended.error, /refused 3 times/)
  p.script.splice(0, p.script.length, { text: '4' })
  assert.equal((await turn('2+2?')).text, '4')
  assert.ok(!said(p.asked.at(-1)).some(([, words]) => words === STOPPED_NOTE))
})

test('iPhone: the same, through its own runtime', async () => {
  const asked = [], finished = []
  let answer = () => {}
  Object.assign(globalThis, { __guguMonotonic: () => performance.now(), __guguUUID: randomUUID, __guguNativeCancel() {}, __guguNativeEvent() {}, __guguNativeProjection() {},
    __guguNativeRequest(id, method, json) {
      const payload = JSON.parse(json)
      if (method === 'model.complete') { asked.push(payload.body); answer(id); return }
      if (method === 'turn.finished') finished.push(payload)
      queueMicrotask(() => globalThis.GuguIOSRuntime.settle(id, method === 'tool.execute' ? '{"ok":false,"code":"not_granted","message":"refused"}' : '{"ok":true}'))
    } })
  await import('./ios/agent.mjs')
  const context = { sessionId: 's', jobId: 'j' }, until = async (ready) => { while (!ready()) await new Promise((resolve) => setTimeout(resolve, 5)) }
  const turn = async (prompt, messages, reply, modelId = 'one') => {
    const asks = asked.length, ends = finished.length
    answer = reply; globalThis.GuguIOSRuntime.start(JSON.stringify({ context, prompt, messages, modelId, systemPrompt: 'p', tools: [{ name: 'phone_calendar_list', actionName: 'calendar.events.list' }] }))
    await until(() => asked.length > asks)
    if (!reply.answers) assert.equal(globalThis.GuguIOSRuntime.cancel(JSON.stringify(context)), true)
    await until(() => finished.length > ends)
    return finished.at(-1)
  }
  const stopped = await turn('essay', [], () => {})
  assert.equal(stopped.status, 'cancelled')
  const again = await turn('poem', stopped.messages, () => {})
  const answering = (finish_reason, message) => Object.assign((id) => queueMicrotask(() => globalThis.GuguIOSRuntime.settle(id, JSON.stringify({ ok: true, data: { choices: [{ finish_reason, message }] } }))), { answers: true })
  const four = answering('stop', { content: '4' })
  assert.equal((await turn('2+2?', again.messages, four, 'two')).text, '4')
  assert.equal(asked.at(-1).model, 'two')
  assert.deepEqual(asked.at(-1).messages.filter(({ role }) => role !== 'system'), ['essay', STOPPED_NOTE, 'poem', STOPPED_NOTE, '2+2?'].map((words) => words === STOPPED_NOTE ? words : `${words}\n${DIRECT_TURN_HINT}`).map((content) => ({ role: 'user', content })))
  // Ended for repeating a refused call, nobody stopped it.
  const looped = await turn('song', [], answering('tool_calls', { content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'phone_calendar_list', arguments: '{"date":"2026-11-08"}' } }] }))
  assert.equal(looped.status, 'failed'); assert.match(looped.error, /refused 3 times/)
  await turn('2+2?', looped.messages, four)
  assert.ok(!JSON.stringify(asked.at(-1).messages).includes(STOPPED_NOTE))
})
