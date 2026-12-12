import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRecordingStreamHandlers } from '../../desktop/electron/recording-stream.ts'
import { recordingCheckpoints } from './recording-checkpoints.mjs'
import { recordingDirectorySource } from './recording-directory-source.mjs'
import { startRecordingStream } from './recording-stream.mjs'

const frame = label => Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413, label)])
const mp3 = frames => Buffer.concat([...frames].map(frame))
const requests = { list: 0, active: 0, read: 0, chunk: 0 }

async function fixture(t) {
  const dir = await mkdtemp(join(process.cwd(), '.d17-directory-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ownerId = randomUUID()
  const output = join(dir, 'received')
  const handlers = createRecordingStreamHandlers({ directory: output, ownerId: async () => ownerId })
  let time = Date.now()
  let generation = 0
  const counts = { ...requests }
  const proof = { ownerId, target: 'desktop', epoch: randomUUID(), enabledAt: time - 1 }
  const files = new Map()
  const reports = []
  const entries = ids => [...files.values()].filter(file => !ids || ids.includes(file.id))
  const recordings = recordingDirectorySource({
    checkpoint: recordingCheckpoints(join(dir, 'observations')),
    version: async () => generation,
    fileIdentity: async (_proof, id) => files.get(id).inode,
    list: async () => { counts.list += 1; return entries() },
    active: async (_proof, ids) => { counts.active += 1; return entries(ids) },
    read: async (_proof, id, offset, length) => { counts.read += 1; return files.get(id).data.subarray(offset, offset + length) },
    now: () => time,
  })
  const stream = startRecordingStream({
    ownerId, config: async () => proof, recordings, signal: new AbortController().signal, now: () => time,
    checkpoint: recordingCheckpoints(join(dir, 'transfers')), report: event => reports.push(event.code),
    remote: async (_target, method, payload) => {
      if (method === 'chunk') counts.chunk += 1
      const reply = await handlers[`recording-stream.${method}`](payload, { request: { user_id: ownerId } })
      if (reply.error) throw reply.error
      return reply.result
    },
  })
  t.after(() => stream.stop())
  return {
    counts, reports,
    put(data, id = 'same.mp3', inode = 'original') { time += 2_001; generation += 1; files.set(id, { id, data, size: data.length, time, inode }) },
    remove(id = 'same.mp3') { generation += 1; files.delete(id) },
    async pulse(elapsed = 0) { time += elapsed; await stream.pulse() },
    async received() {
      const destination = join(output, ownerId)
      const paths = await readdir(destination).catch(error => { if (error.code === 'ENOENT') return []; throw error })
      return Promise.all(paths.filter(file => file.endsWith('.mp3')).map(async file => ({
        data: await readFile(join(destination, file)), interrupted: paths.includes(`${file}.interrupted`),
      })))
    },
  }
}

test('A: replacing a growing recording with smaller static XY sends no XY bytes', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  f.put(mp3('ABC')); await f.pulse()
  const before = f.counts.chunk
  f.put(mp3('XY')); await f.pulse()
  await f.pulse(30_000)
  assert.equal(f.counts.chunk, before)
  assert.deepEqual(await f.received(), [{ data: mp3('ABC'), interrupted: true }])
})

test('A: removing an observation then copying a static same-name XYZ sends zero bytes', async t => {
  const f = await fixture(t)
  f.put(mp3('Q')); await f.pulse()
  f.remove(); await f.pulse()
  f.put(mp3('XYZ')); await f.pulse()
  await f.pulse(30_000)
  assert.equal(f.counts.read, 0)
  assert.equal(f.counts.chunk, 0)
  assert.deepEqual(await f.received(), [])
})

test('A: a new inode at the same path cannot inherit the old growth proof even with an identical prefix', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  f.put(mp3('ABC')); await f.pulse()
  const before = f.counts.chunk
  f.put(mp3('ABCXY'), 'same.mp3', 'replacement'); await f.pulse()
  await f.pulse(30_000)
  assert.equal(f.counts.chunk, before)
  assert.deepEqual(await f.received(), [{ data: mp3('ABC'), interrupted: true }])
})

test('B: middle rewrite AXCD interrupts ABC and requires new growth before another stream', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  f.put(mp3('ABC')); await f.pulse()
  f.put(mp3('AXCD')); await f.pulse()
  await f.pulse(30_000)
  assert.deepEqual(await f.received(), [{ data: mp3('ABC'), interrupted: true }])
  f.put(mp3('AXCDE')); await f.pulse()
  const saved = await f.received()
  assert.equal(saved.length, 2)
  assert.ok(saved.some(file => file.data.equals(mp3('AXCDE')) && !file.interrupted))
})

test('C: removing an old recording allows same-name DE to begin only when it grows to DEF', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  f.put(mp3('ABC')); await f.pulse()
  f.remove(); await f.pulse()
  f.put(mp3('DE')); await f.pulse()
  assert.deepEqual(await f.received(), [{ data: mp3('ABC'), interrupted: true }])
  f.put(mp3('DEF')); await f.pulse()
  await f.pulse(30_000)
  const saved = await f.received()
  assert.equal(saved.length, 2)
  assert.equal(saved.filter(file => file.data.equals(mp3('DEF'))).length, 1)
})

test('D: a quiet trailing partial frame reports unfinished without preventing recovery', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  f.put(Buffer.concat([mp3('AB'), frame('C').subarray(0, 83)])); await f.pulse()
  await f.pulse(10_000)
  assert.ok(!f.reports.includes('recording_pending_frame'))
  await f.pulse(21_000)
  await f.pulse(31_000)
  assert.equal(f.reports.filter(code => code === 'recording_pending_frame').length, 1)
  assert.deepEqual(await f.received(), [{ data: mp3('AB'), interrupted: false }])
  f.put(mp3('ABC')); await f.pulse()
  assert.deepEqual(await f.received(), [{ data: mp3('ABC'), interrupted: false }])
})

test('E: two idle rounds with 500 static entries enumerate the directory once and read zero audio', async t => {
  const f = await fixture(t)
  for (let n = 0; n < 500; n += 1) f.put(mp3('AB'), `static-${n}.mp3`)
  await f.pulse()
  await f.pulse(2_000)
  assert.equal(f.counts.list, 1)
  assert.equal(f.counts.read, 0)
  assert.equal(f.counts.chunk, 0)
  assert.deepEqual(await f.received(), [])
})
