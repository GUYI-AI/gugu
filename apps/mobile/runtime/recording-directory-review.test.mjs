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
const requests = { list: 0, active: 0, identity: 0, read: 0, readBytes: 0, chunk: 0 }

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
  const events = []
  let offline = false
  let loseAck = false
  let beforeSnapshot
  let duringRead
  let accepted = 0
  const entries = ids => [...files.values()].filter(file => !ids || ids.includes(file.id))
  const put = (data, id = 'same.mp3', inode = 'original') => {
    time += 2_001; generation += 1; files.set(id, { id, data, size: data.length, time, inode })
  }
  const sample = id => {
    counts.identity += 1
    const before = beforeSnapshot
    beforeSnapshot = undefined
    before?.()
    const file = files.get(id)
    return { identity: file.inode, size: file.size, time: file.time }
  }
  const makeSource = () => recordingDirectorySource({
    checkpoint: recordingCheckpoints(join(dir, 'observations')),
    version: async () => generation,
    fileIdentity: async (_proof, id) => sample(id).identity,
    snapshot: async (_proof, id) => sample(id),
    list: async () => { counts.list += 1; return entries() },
    active: async (_proof, ids) => { counts.active += 1; return entries(ids) },
    read: async (_proof, id, offset, length) => {
      counts.read += 1
      const bytes = files.get(id).data.subarray(offset, offset + length)
      counts.readBytes += bytes.length
      const append = duringRead
      duringRead = undefined
      append?.()
      return bytes
    },
    now: () => time,
  })
  const makeStream = () => startRecordingStream({
    ownerId, config: async () => proof, recordings: makeSource(), signal: new AbortController().signal, now: () => time,
    checkpoint: recordingCheckpoints(join(dir, 'transfers')), report: event => { reports.push(event.code); events.push(event) },
    remote: async (_target, method, payload) => {
      if (offline) throw new Error('Offline')
      if (method === 'chunk') counts.chunk += 1
      const reply = await handlers[`recording-stream.${method}`](payload, { request: { user_id: ownerId } })
      if (reply.error) throw reply.error
      if (method === 'chunk') accepted = reply.result.offset
      if (loseAck && method === 'chunk') { loseAck = false; throw new Error('lost ACK after write') }
      return reply.result
    },
  })
  let stream = makeStream()
  t.after(() => stream.stop())
  return {
    counts, reports, events,
    offline(value) { offline = value },
    loseAck() { loseAck = true },
    restart() { stream.stop(); stream = makeStream() },
    put,
    accepted: () => accepted,
    replaceDuringMeasurement(data) { beforeSnapshot = () => put(data, 'same.mp3', 'replacement') },
    appendDuringRead(data) { duringRead = () => put(data) },
    remove(id = 'same.mp3') { generation += 1; files.delete(id) },
    async pulse(elapsed = 0) { time += elapsed; await stream.pulse() },
    async received(published = false) {
      const destination = join(output, ownerId)
      const paths = await readdir(destination).catch(error => { if (error.code === 'ENOENT') return []; throw error })
      const staged = paths.filter(file => file.endsWith('.mp3.pending'))
      const recordings = published || !staged.length ? paths.filter(file => file.endsWith('.mp3')) : staged
      return Promise.all(recordings.map(async file => ({
        data: await readFile(join(destination, file)), interrupted: paths.includes(`${file.replace(/\.pending$/, '')}.interrupted`),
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

const withTail = (prefix, tail) => Buffer.concat([mp3(prefix), frame(tail).subarray(0, 83)])

test('F: the first observation stores identity and larger static replacement sends no bytes', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  assert.equal(f.counts.identity, 1)
  f.put(mp3('XYZ'), 'same.mp3', 'replacement'); await f.pulse()
  await f.pulse(31_000)
  assert.equal(f.counts.read, 0)
  assert.equal(f.counts.chunk, 0)
  assert.deepEqual(await f.received(), [])
})

test('G: a reconnect after an offline quiet threshold reports the residual tail once and sends only AB', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  f.offline(true)
  f.put(withTail('AB', 'C')); await f.pulse()
  f.offline(false)
  await f.pulse(31_000)
  await f.pulse(32_000)
  assert.deepEqual(await f.received(), [{ data: mp3('AB'), interrupted: false }])
  assert.equal(f.reports.filter(code => code === 'recording_pending_frame').length, 1)
})

test('H: a committed chunk with a lost ACK reconciles once and recovers only its own unfinished tail', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); f.put(mp3('D'), 'other.mp3'); await f.pulse()
  f.put(withTail('AB', 'C')); f.put(withTail('DE', 'F'), 'other.mp3'); await f.pulse()
  await f.pulse(31_000)
  const pending = f.events.filter(event => event.code === 'recording_pending_frame').map(event => event.recordingId)
  assert.equal(new Set(pending).size, 2)
  f.loseAck()
  f.put(mp3('ABC')); await f.pulse()
  f.restart()
  await f.pulse(4_000)
  await f.pulse(31_000)
  const recovered = f.events.filter(event => event.frameComplete)
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0].bytes, 0)
  const credited = f.events.filter(event => event.recordingId === recovered[0].recordingId && event.offset === 1_251 && event.bytes > 0)
  assert.deepEqual(credited.map(event => event.bytes), [417])
  assert.equal(recovered[0].offset, 1_251)
  assert.ok(pending.includes(recovered[0].recordingId))
  assert.equal(f.counts.chunk, 3)
  const saved = await f.received()
  assert.equal(saved.length, 2)
  assert.ok(saved.some(file => file.data.equals(mp3('ABC')) && !file.interrupted))
})

test('I: 60 rounds of continuous normal growth still append all bytes with bounded reads', async t => {
  const f = await fixture(t)
  const scans = []
  for (let count = 1; count <= 61; count += 1) {
    const before = f.counts.read
    f.put(mp3('A'.repeat(count))); await f.pulse()
    scans.push(f.counts.read - before)
  }
  t.diagnostic(JSON.stringify({ reads: f.counts.read, readBytes: f.counts.readBytes, last: scans.at(-1), max: Math.max(...scans), calls: f.counts.chunk }))
  assert.deepEqual(await f.received(), [{ data: mp3('A'.repeat(61)), interrupted: false }])
  assert.equal(f.counts.chunk, 60)
  assert.ok(Math.max(...scans) <= 12)
})

test('J: the audit advances across a large prefix without withholding a staged, unpublished append', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  const base = mp3('A'.repeat(2_115))
  f.put(base); await f.pulse()
  for (let n = 0; n < 10; n += 1) await f.pulse(2_000)
  const next = Buffer.concat([base, mp3('D')])
  const before = f.counts.read
  f.put(next); await f.pulse()
  assert.ok(f.counts.read - before <= 14)
  assert.ok((await f.received())[0].data.equals(next))
  assert.deepEqual(await f.received(true), [])

  const mutated = Buffer.concat([next, mp3('E')])
  mutated[base.length - 100] ^= 1
  f.put(mutated)
  for (let n = 0; n < 5; n += 1) await f.pulse(2_000)
  assert.ok((await f.received())[0].interrupted)
  assert.deepEqual(await f.received(true), [])
})

test('K: an inode swap between list and descriptor acquisition uses the replacement size as the fresh baseline', async t => {
  const f = await fixture(t)
  f.put(mp3('A'))
  f.replaceDuringMeasurement(mp3('XYZ'))
  await f.pulse()
  await f.pulse(2_000)
  await f.pulse(31_000)
  assert.equal(f.counts.read, 0)
  assert.equal(f.counts.chunk, 0)
  assert.deepEqual(await f.received(), [])
})

test('L: sustained 32,109-byte growth progresses past the budget and catches up after reconnect', async t => {
  const f = await fixture(t)
  const scans = []
  let offset25
  let offset40
  let target
  f.put(mp3('A')); await f.pulse()
  for (let n = 1; n <= 60; n += 1) {
    const before = f.counts.read
    target = mp3('A'.repeat(1 + 77 * n))
    f.put(target); await f.pulse()
    scans.push(f.counts.read - before)
    if (n === 25) offset25 = f.accepted()
    if (n === 40) offset40 = f.accepted()
  }
  const whileGrowing = { offset: f.accepted(), sends: f.counts.chunk, reads: f.counts.read, bytes: f.counts.readBytes, last: scans.at(-1), max: Math.max(...scans) }
  t.diagnostic(JSON.stringify({ offset25, offset40, ...whileGrowing, target: target.length, backlog: target.length - whileGrowing.offset }))
  assert.ok(offset40 > offset25)
  assert.ok(whileGrowing.offset > offset40)
  assert.ok(target.length - whileGrowing.offset <= 2 * 32_109)
  assert.ok(whileGrowing.max <= 14)

  target = Buffer.concat([target, mp3('B'.repeat(77))])
  f.offline(true); f.put(target); await f.pulse()
  f.restart(); f.offline(false)
  let drainPulses = 0
  while (f.accepted() < target.length && drainPulses < 6) { drainPulses += 1; await f.pulse(2_000) }
  t.diagnostic(JSON.stringify({ drainPulses, final: f.accepted(), totalSends: f.counts.chunk, totalReads: f.counts.read, totalReadBytes: f.counts.readBytes }))
  const [saved, ...extra] = await f.received()
  assert.equal(extra.length, 0)
  assert.ok(saved?.data.equals(target) && !saved.interrupted, 'reconnected file matches the source bytes')
})

test('M: growth within a read leaves later bytes for the next round without starving the captured range', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  for (let n = 1; n <= 12; n += 1) {
    const captured = mp3('A'.repeat(77 * n))
    f.put(captured)
    f.appendDuringRead(Buffer.concat([captured, mp3('A')]))
    await f.pulse()
  }
  t.diagnostic(JSON.stringify({ offsets: f.accepted(), sends: f.counts.chunk, reads: f.counts.read, bytes: f.counts.readBytes }))
  assert.equal(f.counts.chunk, 12)
  assert.equal(f.accepted(), 12 * 77 * 417)
  await f.pulse(2_000)
  assert.deepEqual(await f.received(), [{ data: mp3('A'.repeat(12 * 77 + 1)), interrupted: false }])
})

test('N: 180 continuous rounds reach every captured boundary and removal preserves the staged tail as interrupted', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  let target
  let firstLag = 0
  let maxReads = 0
  for (let n = 1; n <= 180; n += 1) {
    const before = f.counts.read
    target = mp3('A'.repeat(1 + 77 * n))
    f.put(target); await f.pulse()
    if (!firstLag && f.accepted() !== target.length) firstLag = n
    maxReads = Math.max(maxReads, f.counts.read - before)
  }
  t.diagnostic(JSON.stringify({ firstLag, source: target.length, received: f.accepted(), sends: f.counts.chunk, reads: f.counts.read, bytes: f.counts.readBytes, maxReads }))
  assert.equal(firstLag, 0)
  assert.equal(f.counts.chunk, 180)
  assert.ok(maxReads <= 14)
  assert.deepEqual(await f.received(true), [])
  f.remove(); await f.pulse()
  const [staged, ...extra] = await f.received()
  assert.equal(extra.length, 0)
  assert.ok(staged?.data.equals(target) && staged.interrupted, 'the complete received tail remains recoverable, not published')
  assert.deepEqual(await f.received(true), [])
})

test('O: rewriting an already audited middle block cannot compose the pending tail into a playable file', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  for (let n = 1; n <= 25; n += 1) { f.put(mp3('A'.repeat(1 + 77 * n))); await f.pulse() }
  f.put(mp3('A'.repeat(1 + 77 * 25) + 'B'.repeat(77))); await f.pulse()
  const altered = 'A'.repeat(500) + 'X' + 'A'.repeat(1 + 77 * 25 - 501) + 'B'.repeat(77) + 'C'.repeat(77)
  f.put(mp3(altered)); await f.pulse()
  assert.equal((await f.received(true)).length, 0, 'no mixed old-prefix/new-tail MP3 is exposed')
  for (let n = 0; n < 6; n += 1) await f.pulse(2_000)
  const old = await f.received()
  assert.equal(old.length, 1)
  assert.ok(old[0].interrupted)
  assert.deepEqual(await f.received(true), [])

  const next = mp3(altered + 'D')
  f.put(next); await f.pulse()
  assert.deepEqual(await f.received(true), [])
  for (let n = 0; n < 30; n += 1) await f.pulse(2_000)
  const published = await f.received(true)
  assert.equal(published.length, 1)
  assert.ok(published[0].data.equals(next) && !published[0].interrupted, 'only byte-exact replacement is published')
})

test('P: publishing a quiet verified snapshot never exposes the next staged append in-place', async t => {
  const f = await fixture(t)
  f.put(mp3('A')); await f.pulse()
  f.put(mp3('AB')); await f.pulse()
  assert.deepEqual(await f.received(true), [])
  await f.pulse(31_000)
  assert.deepEqual(await f.received(true), [{ data: mp3('AB'), interrupted: false }])
  f.put(mp3('ABC')); await f.pulse()
  assert.deepEqual(await f.received(true), [{ data: mp3('AB'), interrupted: false }])
  await f.pulse(31_000)
  assert.deepEqual(await f.received(true), [{ data: mp3('ABC'), interrupted: false }])
})

const id3v1 = Buffer.alloc(128)
id3v1.write('TAGFixture')
id3v1[127] = 255

for (const [label, tail] of [
  ['complete ID3v1', id3v1],
  ['truncated ID3v1', id3v1.subarray(0, 127)],
  ['non-TAG trailing bytes', Buffer.alloc(128)],
  ['ID3v1 plus an unexpected byte', Buffer.concat([id3v1, Buffer.alloc(1)])],
  ['partial MPEG frame', mp3('D').subarray(0, 128)],
]) {
  test(`Q: ${label} at an exact MPEG frame boundary`, async t => {
    const f = await fixture(t)
    const audio = mp3('ABC')
    f.put(mp3('A')); await f.pulse()
    f.put(Buffer.concat([audio, tail])); await f.pulse()
    for (let i = 0; i < 60; i += 1) await f.pulse(2_000)
    assert.equal(f.accepted(), audio.length)
    if (label === 'complete ID3v1') {
      assert.deepEqual(await f.received(true), [{ data: audio, interrupted: false }])
      assert.ok(!f.reports.includes('recording_pending_frame'))
      return
    }
    assert.deepEqual(await f.received(true), [])
    assert.ok(f.reports.includes('recording_pending_frame'))
    if (label !== 'partial MPEG frame') return
    f.put(mp3('ABCD')); await f.pulse(); await f.pulse(31_000)
    assert.deepEqual(await f.received(true), [{ data: mp3('ABCD'), interrupted: false }])
  })
}

const id3v2 = Buffer.concat([Buffer.from([73, 68, 51, 3, 0, 0, 0, 0, 0, 53]), Buffer.alloc(53)])
const resumeMatrix = ['online', 'offline', 'lost ACK', 'offline and lost ACK']

async function expectRecovery(f, audio, warnings) {
  const recovered = f.events.filter(event => event.frameComplete)
  assert.deepEqual(await f.received(true), [{ data: audio, interrupted: false }])
  assert.equal(recovered.length, warnings.length ? 1 : 0)
  if (!warnings.length) return
  assert.equal(recovered[0].bytes, 0)
  assert.equal(recovered[0].offset, audio.length)
  assert.ok(warnings.every(event => event.recordingId === recovered[0].recordingId))
}

for (const head of [false, true]) for (const tail of [false, true]) for (const mode of resumeMatrix) {
  test(`R: ID3v2=${head} ID3v1=${tail} transport=${mode}`, async t => {
    const f = await fixture(t)
    const audio = mp3('ABC')
    const prefix = head ? id3v2 : Buffer.alloc(0)
    f.put(Buffer.concat([prefix, mp3('A')])); await f.pulse()
    const drop = mode.includes('offline')
    if (drop) f.offline(true)
    if (mode.includes('ACK')) f.loseAck()
    f.put(Buffer.concat([prefix, audio, tail ? id3v1 : Buffer.alloc(0)])); await f.pulse()
    f.offline(false)
    await f.pulse(31_000)
    await f.pulse(31_000)
    await f.pulse(2_000)
    assert.ok(!f.reports.includes('recording_pending_frame'))
    await expectRecovery(f, audio, f.events.filter(event => event.failed))
    assert.equal(f.counts.chunk, 1)
  })
}

for (const mode of ['same process', 'restart', 'already published']) {
  test(`S: partial ID3v1 recovery after ${mode}`, async t => {
    const f = await fixture(t)
    const audio = mp3('ABC')
    f.put(mp3('A')); await f.pulse()
    if (mode === 'already published') {
      f.put(audio); await f.pulse(); await f.pulse(31_000)
    }
    f.put(Buffer.concat([audio, id3v1.subarray(0, 127)])); await f.pulse(); await f.pulse(31_000)
    const warnings = f.events.filter(event => event.code === 'recording_pending_frame')
    assert.equal(warnings.length, 1)
    assert.equal((await f.received(true)).length, mode === 'already published' ? 1 : 0)
    if (mode === 'restart') f.restart()
    f.put(Buffer.concat([audio, id3v1])); await f.pulse(); await f.pulse(31_000); await f.pulse(31_000)
    await expectRecovery(f, audio, warnings)
    assert.equal(f.counts.chunk, 1)
  })
}
