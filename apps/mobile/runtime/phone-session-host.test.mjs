import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import { createPhoneSessionHost } from './phone-session-host.mjs'
import { createSessionHostClient } from '../../desktop/src/session/shared/lib/ipc/session-host-client.ts'
import { createPieceJoiner, createSeqOrderer, toPieces } from '../../desktop/src/session/shared/lib/ipc/session-host-device-frames.ts'
import { HOST_WS_STALE_MS } from '../../desktop/src/session/shared/lib/ipc/host-ws-protocol.ts'

const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)) }
const cursor = (seq) => ({ epoch: 'e', seq })

/** A phone host whose session `S` the test moves on: `after` reads what was added since a cursor. */
function phone() {
  const reads = []
  const listeners = new Set()
  let seq = 1
  const invoke = async (channel, args, _requestId, source) => {
    reads.push({ channel, input: args[0], source })
    if (channel === 'sessionTimeline.sessionSnapshot') return { cursor: cursor(seq), turns: [] }
    if (channel === 'sessionTimeline.sessionAfter') return { ok: true, batch: { cursor: cursor(seq), turns: seq > args[0].cursor.seq ? [{ id: `t${seq}` }] : [] } }
    if (channel === 'sessionTimeline.sessionSend') throw Object.assign(new Error('full'), { code: 'queue_full', admission: 'rejected' })
    if (channel === 'agentSession.list_models') return ['m']
    if (channel === 'sessions.lifeView') return { sessionId: args[0], version: seq }
    if (channel === 'sessionTimeline.sessionOlder') return { epoch: 'e', turns: Array.from({ length: 500 }, (_, i) => ({ id: `t${i}`, text: 'word '.repeat(20) })), hasOlder: false }
    throw Object.assign(new Error(`no ${channel}`), { code: 'unknown_method' })
  }
  const host = createPhoneSessionHost({ invoke, onChanged: (listener) => { listeners.add(listener); return () => listeners.delete(listener) } })
  return { host, reads, listeners, advance: (sessionId = 'S') => { seq += 1; for (const listener of listeners) listener(sessionId) } }
}

/** The page's own session-host client over a line straight into the host's `taskhost.*` handlers. */
function reader(host, { pack = false } = {}) {
  const pushed = []
  const open = async ({ onFrame, onClose }) => {
    const client = `client${Math.random().toString(36).slice(2, 12)}`
    const order = createSeqOrderer(createPieceJoiner(onFrame, { read: async (z) => gunzipSync(Buffer.from(z, 'base64')).toString(), failed: (error) => { throw error } }))
    const publish = (batch) => { pushed.push(batch); order(batch.seq, batch.frames) }
    const opened = await host.handle('taskhost.open', { client, ...(pack ? { pack: ['gzip'] } : {}) }, { owner: 'peer', source: { kind: 'device-rpc' }, publish })
    assert.equal(opened.result.opened, true)
    let seq = 0
    return {
      send: (frame) => {
        for (const frames of toPieces([frame])) void host.handle('taskhost.frame', { client, seq: seq++, frames }, { owner: 'peer', publish }).then((reply) => { if (reply.error) onClose(reply.error.code) })
        return 'queued'
      },
      close: () => { void host.handle('taskhost.close', { client }, {}) },
    }
  }
  return { client: createSessionHostClient(open, { subscribeEvents: true, heartbeatMs: 0 }), pushed }
}

test('a reader that follows the life view is pushed it after each read of its session', async () => {
  const p = phone()
  const { client } = reader(p.host)
  const heard = []
  client.api.eventOn('session:life-view', (view) => heard.push(['life', view]))
  client.api.eventOn('session-timeline:push.sub', () => heard.push(['timeline']))
  await client.api.invoke('sessionTimeline.sessionSubscribe', { conversationId: 'session:S', subscriptionId: 'sub', cursor: null })
  await flush()
  p.advance('S')
  await flush()
  assert.deepEqual(heard, [['timeline'], ['life', { sessionId: 'S', version: 2 }]])
  client.close()
})

test('a subscription is pushed what its session gained, read on from its cursor when the host says it changed', async () => {
  const p = phone()
  const { client } = reader(p.host)
  const results = []
  client.api.eventOn('session-timeline:push.sub', (event) => results.push(event))
  const subscribed = await client.api.invoke('sessionTimeline.sessionSubscribe', { conversationId: 'session:S', subscriptionId: 'sub', cursor: null, trim: true, terminalPatch: true })
  assert.deepEqual(subscribed, { ok: true, value: { subscriptionId: 'sub' } })
  await flush()
  // No cursor: from now, nothing read on until something changes.
  assert.deepEqual(results, [])
  assert.equal(p.reads.filter((read) => read.channel === 'sessionTimeline.sessionAfter').length, 0)

  p.advance('other')
  await flush()
  assert.deepEqual(results, [])

  p.advance('S')
  await flush()
  assert.equal(results.length, 1)
  assert.deepEqual(results[0], { subscriptionId: 'sub', result: { ok: true, batch: { cursor: cursor(3), turns: [{ id: 't3' }] } } })
  const after = p.reads.filter((read) => read.channel === 'sessionTimeline.sessionAfter')
  assert.deepEqual(after.at(-1).input, { conversationId: 'session:S', cursor: cursor(1), trim: true, terminalPatch: true })

  await client.api.invoke('sessionTimeline.sessionUnsubscribe', { subscriptionId: 'sub' })
  p.advance('S')
  await flush()
  assert.equal(results.length, 1)
  client.close()
})

test('a reader holding a cursor is read on from it at once; an unchanged read pushes nothing', async () => {
  const p = phone()
  const { client } = reader(p.host)
  const results = []
  client.api.eventOn('session-timeline:push.a', (event) => results.push(event))
  client.api.eventOn('session-timeline:push.b', (event) => results.push(event))
  await client.api.invoke('sessionTimeline.sessionSubscribe', { conversationId: 'S', subscriptionId: 'a', cursor: cursor(0) })
  await client.api.invoke('sessionTimeline.sessionSubscribe', { conversationId: 'S', subscriptionId: 'b', cursor: cursor(1) })
  await flush()
  assert.deepEqual(results.map((event) => event.subscriptionId), ['a'])
  client.close()
})

test('calls answer as the desktop router does: sessionTimeline wrapped, failures kept with their code and admission', async () => {
  const p = phone()
  const { client } = reader(p.host)
  assert.deepEqual(await client.api.invoke('sessionTimeline.sessionSnapshot', { conversationId: 'S' }), { ok: true, value: { cursor: cursor(1), turns: [] } })
  assert.deepEqual(await client.api.invoke('sessionTimeline.sessionSend', { conversationId: 'S', text: 'x' }), { ok: false, error: { code: 'queue_full', message: 'full', admission: 'rejected' } })
  assert.deepEqual(await client.api.invoke('agentSession.list_models', {}), ['m'])
  await assert.rejects(client.api.invoke('nope.channel'), /no nope\.channel/)
  assert.ok(p.reads.every((read) => read.source.kind === 'device-rpc'))

  const once = await p.host.handle('taskhost.call', { channel: 'sessionTimeline.sessionSnapshot', args: [{ conversationId: 'S' }], protocol: 20 }, {})
  assert.deepEqual(once.result.value, { ok: true, value: { cursor: cursor(1), turns: [] } })
  client.close()
})

test('a window not heard for two beats is let go with its subscriptions; a frame to it is refused as not open', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  const p = phone()
  const publish = () => undefined
  await p.host.handle('taskhost.open', { client: 'quietclient1' }, { owner: 'peer', publish })
  assert.equal(p.listeners.size, 1)
  t.mock.timers.tick(HOST_WS_STALE_MS + 20_000)
  assert.equal(p.listeners.size, 0)
  const refused = await p.host.handle('taskhost.frame', { client: 'quietclient1', seq: 0, frames: [] }, { owner: 'peer', publish })
  assert.equal(refused.error.code, 'not_open')
})

test('the windows a link opened go when that link goes', async () => {
  const p = phone()
  await p.host.handle('taskhost.open', { client: 'linkAclient' }, { owner: 'A', publish: () => undefined })
  await p.host.handle('taskhost.open', { client: 'linkBclient' }, { owner: 'B', publish: () => undefined })
  p.host.closeOwner('A')
  assert.equal((await p.host.handle('taskhost.frame', { client: 'linkAclient', seq: 0, frames: [] }, {})).error.code, 'not_open')
  assert.equal((await p.host.handle('taskhost.frame', { client: 'linkBclient', seq: 0, frames: [] }, {})).result.ok, true)
  p.host.close()
})

test('a reader that reads packed frames is sent large ones gzip-packed', async () => {
  const p = phone()
  const { client, pushed } = reader(p.host, { pack: true })
  const older = await client.api.invoke('sessionTimeline.sessionOlder', { conversationId: 'S', beforeTurnId: 't' })
  assert.equal(older.value.turns.length, 500)
  assert.ok(pushed.some((batch) => batch.frames.some((piece) => 'z' in piece)))
  client.close()
})
