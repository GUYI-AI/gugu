import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRecordingStreamHandlers, RECORDING_CHUNK } from '../../desktop/electron/recording-stream.ts'
import { recordingCheckpoints } from './recording-checkpoints.mjs'
import { recordingDirectorySource } from './recording-directory-source.mjs'
import { startRecordingStream } from './recording-stream.mjs'

const frame = letter => Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413, letter)])
const mp3 = (...letters) => Buffer.concat(letters.map(frame))

async function fixture(t) {
  const root = await mkdtemp(join(process.cwd(), '.d17-recording-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const owner = randomUUID()
  const input = join(root, 'phone')
  const output = join(root, 'desktop')
  await mkdir(input)
  const handlers = createRecordingStreamHandlers({ directory: output, ownerId: async () => owner })
  const receive = (part, user_id = owner) => handlers[RECORDING_CHUNK](part, { request: { user_id } })
  const saved = () => readdir(join(output, owner)).then(names => names.filter(name => name.endsWith('.mp3')))
  const bytes = async (name) => readFile(join(output, owner, name ?? (await saved())[0]))
  const remote = async (_target, method, part) => {
    const reply = await handlers[`recording-stream.${method}`](part, { request: { user_id: owner } })
    if (reply.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code })
    return reply.result
  }
  return { owner, input, output: join(output, owner), remote, receive, saved, bytes, checkpoint: recordingCheckpoints(join(input, 'checkpoints')) }
}

function source(ownerId, epoch, initial) {
  let bytes = initial
  return {
    ownerId, epoch, id: randomUUID(), startedAt: Date.now(), consentedOffset: 0, finished: false,
    read: async (offset, count) => bytes.subarray(offset, offset + count),
    put(value) { bytes = value },
  }
}

function harness(t, f, options = {}) {
  const consent = { ownerId: f.owner, target: 'desktop', epoch: randomUUID() }
  const first = source(f.owner, consent.epoch, mp3('A', 'B'))
  let config = consent
  let records = [first]
  let now = Date.now()
  const reports = []
  const run = () => {
    const stream = startRecordingStream({
      ownerId: f.owner, config: async () => config, recordings: async () => records,
      signal: new AbortController().signal, checkpoint: f.checkpoint, remote: options.remote ?? f.remote,
      report: row => reports.push(row), now: () => now,
    })
    t.after(() => stream.stop())
    return stream
  }
  return { run, first, consent, reports, setRecords(value) { records = value }, setConfig(value) { config = value }, next() { now += 2_001 } }
}

test('restarts reconcile a lost acknowledgement and keep appending to one file', async t => {
  const f = await fixture(t)
  const offsets = []
  const h = harness(t, f, { remote: async (...args) => {
    const result = await f.remote(...args)
    if (args[1] === 'chunk') {
      offsets.push(args[2].offset)
      if (offsets.length === 1) throw new Error('reply lost')
    }
    return result
  } })
  const first = h.run()
  await first.pulse()
  assert.deepEqual(await f.bytes(), mp3('A', 'B'))
  first.stop()
  h.first.put(mp3('A', 'B', 'C'))
  await h.run().pulse()
  assert.deepEqual(await f.bytes(), mp3('A', 'B', 'C'))
  assert.deepEqual(offsets, [0, mp3('A', 'B').length])
  assert.match((await f.saved())[0], /^\d{4}-\d\d-\d\dT.*Z-.*\.mp3$/)
  assert.equal((await f.saved()).length, 1)
})

test('a static or copied MP3 and old-account or old-consent handles are never opened', async t => {
  const f = await fixture(t)
  await writeFile(join(f.input, 'copied.mp3'), mp3('A', 'B'))
  let opens = 0
  const h = harness(t, f)
  h.setRecords([
    { ownerId: f.owner, epoch: 'old', read() { opens += 1 } },
    { ownerId: randomUUID(), epoch: h.consent.epoch, read() { opens += 1 } },
  ])
  await h.run().pulse()
  assert.equal(opens, 0)
  await assert.rejects(f.saved, { code: 'ENOENT' })
})

test('revocation during a read aborts before send and re-consent requires a fresh baseline', async t => {
  const f = await fixture(t)
  const started = Promise.withResolvers()
  const finishRead = Promise.withResolvers()
  const h = harness(t, f)
  h.first.read = async (_offset, _count, signal) => { started.resolve(signal); return finishRead.promise }
  const stream = h.run()
  const pending = stream.pulse()
  const signal = await started.promise
  h.setConfig(null)
  stream.invalidate()
  assert.equal(signal.aborted, true)
  finishRead.resolve(mp3('A', 'B'))
  await pending
  h.setConfig({ ...h.consent, epoch: randomUUID() })
  await stream.pulse()
  await assert.rejects(f.saved, { code: 'ENOENT' })
})

test('an account switch after a lost reply cannot requeue the previous owner’s audio', async t => {
  const f = await fixture(t)
  let requests = 0
  const h = harness(t, f, { remote: async (...args) => {
    if (args[1] !== 'chunk') return f.remote(...args)
    requests += 1
    throw new Error('temporary failure')
  } })
  const stream = h.run()
  await stream.pulse()
  stream.invalidate()
  h.setConfig({ ...h.consent, ownerId: randomUUID() })
  h.next()
  await stream.pulse()
  assert.equal(requests, 1)
})

test('same-name replacement or a truncate-and-regrow never appends a new tail to an old prefix', async t => {
  const f = await fixture(t)
  const h = harness(t, f)
  const stream = h.run()
  h.first.put(mp3('A', 'B', 'C'))
  await stream.pulse()
  h.first.put(mp3('D', 'E', 'F', 'G', 'H', 'I'))
  await stream.pulse()
  const outputs = await Promise.all((await f.saved()).map(f.bytes))
  assert.equal(outputs.length, 2)
  assert.ok(outputs.some(buffer => buffer.equals(mp3('A', 'B', 'C'))))
  assert.ok(outputs.some(buffer => buffer.equals(mp3('D', 'E', 'F', 'G', 'H', 'I'))))
  assert.ok(h.reports.some(row => row.code === 'recording_rewritten'))
})

test('a mid-frame consent baseline starts at a whole MP3 frame and deletion marks interruption', async t => {
  const f = await fixture(t)
  const h = harness(t, f)
  const stream = h.run()
  h.first.consentedOffset = 15
  h.first.put(Buffer.concat([mp3('A', 'B', 'C'), frame('D').subarray(0, 153)]))
  await stream.pulse()
  assert.deepEqual(await f.bytes(), mp3('B', 'C'))
  h.setRecords([])
  await stream.pulse()
  assert.ok((await readdir(f.output)).some(name => name.endsWith('.interrupted')))
  assert.ok(h.reports.some(row => row.code === 'recording_source_lost'))
})

test('a renamed source terminates its old stream and a finished incomplete frame is not appended', async t => {
  const f = await fixture(t)
  const h = harness(t, f)
  const stream = h.run()
  await stream.pulse()
  const replacement = source(f.owner, h.consent.epoch, Buffer.concat([mp3('D', 'E'), frame('F').subarray(0, 90)]))
  replacement.finished = true
  h.setRecords([replacement])
  await stream.pulse()
  await stream.pulse()
  const files = await readdir(f.output)
  assert.equal(files.filter(name => name.endsWith('.interrupted')).length, 2)
  const outputs = await Promise.all((await f.saved()).map(f.bytes))
  assert.ok(outputs.some(buffer => buffer.equals(mp3('D', 'E'))))
  assert.ok(h.reports.some(row => row.code === 'recording_incomplete_frame'))
})

test('a dropped or conflicting receiver file cannot starve a later recording', async t => {
  const f = await fixture(t)
  const h = harness(t, f)
  const stream = h.run()
  await stream.pulse()
  const [removed] = await f.saved()
  await rm(join(f.output, removed))
  h.first.put(mp3('A', 'B', 'C'))
  const other = source(f.owner, h.consent.epoch, mp3('D', 'E'))
  h.setRecords([h.first, other])
  await stream.pulse()
  assert.deepEqual(await f.bytes(), mp3('D', 'E'))
  assert.ok(h.reports.some(row => row.code === 'recording_missing'))
})

test('receiver refuses another account, invalid bytes, ahead-of-file positions, and conflicting retries', async t => {
  const f = await fixture(t)
  const part = { recordingId: randomUUID(), startedAt: Date.now(), offset: 0, data: 'YWJj' }
  assert.equal((await f.receive(part, randomUUID())).error.code, 'forbidden')
  assert.equal((await f.receive({ ...part, data: '?$%' })).error.code, 'invalid_payload')
  assert.deepEqual((await f.receive(part)).result, { offset: 3 })
  assert.equal((await f.receive({ ...part, offset: 5 })).error.code, 'recording_conflict')
  assert.equal((await f.receive({ ...part, data: 'ZGVm' })).error.code, 'recording_conflict')
  assert.deepEqual(await f.bytes(), Buffer.from('abc'))
})

test('only post-baseline continued growth is eligible and observation survives a same-consent restart', async t => {
  const f = await fixture(t)
  const proof = { ownerId: f.owner, epoch: randomUUID(), target: 'desktop', enabledAt: 100 }
  let files = [
    { id: 'static-copy', size: 10, time: 103 },
    { id: 'system-recorder', size: 20, time: 103 },
    { id: 'old-file', size: 80, time: 90 },
  ]
  const open = () => recordingDirectorySource({ checkpoint: f.checkpoint, list: async () => files,
    read: async () => { throw new Error('Observing metadata must not open the file') } })
  const { signal } = new AbortController()
  assert.deepEqual(await open()(proof, signal), [])
  files = files.map(file => file.id === 'system-recorder' ? { ...file, size: 30, time: 104 } : file)
  assert.deepEqual((await open()(proof, signal)).map(file => file.id), ['system-recorder'])
  assert.deepEqual(await open()({ ...proof, epoch: randomUUID() }, signal), [])
})

test('a directory error preserves both checkpoints and existing stream; resume backfills once', async t => {
  const f = await fixture(t)
  const h = harness(t, f)
  let unavailable = false
  const remote = startRecordingStream({
    ownerId: f.owner, config: async () => h.consent, signal: new AbortController().signal,
    recordings: async () => { if (unavailable) throw Object.assign(new Error('Missing directory'), { code: 'recording_directory_unavailable' }); return [h.first] },
    checkpoint: f.checkpoint, remote: f.remote, report: row => h.reports.push(row),
  })
  t.after(() => remote.stop())
  await remote.pulse()
  unavailable = true
  h.first.put(mp3('A', 'B', 'C'))
  await remote.pulse()
  assert.deepEqual(await f.bytes(), mp3('A', 'B'))
  assert.ok(h.reports.some(row => row.code === 'recording_directory_unavailable'))
  unavailable = false
  await remote.pulse()
  await remote.pulse()
  assert.deepEqual(await f.bytes(), mp3('A', 'B', 'C'))
  assert.equal((await f.saved()).length, 1)
})
