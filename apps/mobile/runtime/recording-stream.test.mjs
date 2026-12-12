import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { test } from 'node:test'
import { createRecordingStreamHandlers, RECORDING_CHUNK } from '../../desktop/electron/recording-stream.ts'
import { startRecordingStream } from './recording-stream.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(process.cwd(), '.d17-recording-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const owner = randomUUID()
  const input = join(root, 'phone')
  const output = join(root, 'desktop')
  await mkdir(input)
  const handlers = createRecordingStreamHandlers({ directory: output, ownerId: async () => owner })
  const receive = (part, user_id = owner) => handlers[RECORDING_CHUNK](part, { request: { user_id } })
  const saved = () => readdir(join(output, owner))
  const bytes = async () => readFile(join(output, owner, (await saved())[0]), 'utf8')
  return { owner, input, output, receive, saved, bytes }
}
test('simulated growth produces one start-time-named file and preserves lost-reply offsets', async t => {
  const f = await fixture(t)
  const config = { directory: f.input, target: 'desktop', enabledAt: Date.now() }
  const acks = []
  let lost = true
  const stream = startRecordingStream({
    config: async () => config,
    signal: new AbortController().signal,
    send: async (_target, part) => {
      acks.push(part.offset)
      const r = await f.receive(part)
      if (lost) { lost = false; throw new Error('reply lost') }
      return r.result.offset
    },
  })
  t.after(() => stream.stop())
  await wait(20)
  const path = join(f.input, 'synthetic.mp3')
  await writeFile(path, 'aaa')
  await stream.pulse()
  assert.equal(await f.bytes(), 'aaa')
  await appendFile(path, 'bbb')
  await stream.pulse()
  assert.equal(await f.bytes(), 'aaabbb')
  await appendFile(path, 'ccc')
  await stream.pulse()
  assert.equal(await f.bytes(), 'aaabbbccc')
  assert.deepEqual(acks, [0, 0, 6])
  assert.match((await f.saved())[0], /^\d{4}-\d\d-\d\dT.*Z-.*\.mp3$/)
  assert.equal((await f.saved()).length, 1)
})
test('a recording present before consent is not uploaded, revocation prevents later appends', async t => {
  const f = await fixture(t)
  const path = join(f.input, 'synthetic.mp3')
  await writeFile(path, 'before')
  await wait(20)
  let config = { directory: f.input, target: 'desktop', enabledAt: Date.now() }
  const stream = startRecordingStream({
    config: async () => config,
    signal: new AbortController().signal,
    send: async (_target, part) => (await f.receive(part)).result.offset,
  })
  t.after(() => stream.stop())
  await stream.pulse()
  await assert.rejects(f.saved, { code: 'ENOENT' })
  await appendFile(path, 'after')
  await stream.pulse()
  assert.equal(await f.bytes(), 'after')
  config = null
  await appendFile(path, 'revoked')
  await stream.pulse()
  assert.equal(await f.bytes(), 'after')
})
test('receiver refuses another account, invalid bytes and ahead-of-file offsets', async t => {
  const f = await fixture(t)
  const part = { recordingId: randomUUID(), startedAt: Date.now(), offset: 0, data: 'YWJj' }
  assert.equal((await f.receive(part, randomUUID())).error.code, 'forbidden')
  assert.equal((await f.receive({ ...part, data: '?$%' })).error.code, 'invalid_payload')
  assert.deepEqual((await f.receive(part)).result, { offset: 3 })
  await assert.rejects(f.receive({ ...part, offset: 5 }), /out of order/)
  await assert.rejects(f.receive({ ...part, data: 'ZGVm' }), /differs/)
  assert.equal(await f.bytes(), 'abc')
})
