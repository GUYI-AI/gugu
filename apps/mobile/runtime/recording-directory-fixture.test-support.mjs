import { randomUUID } from 'node:crypto'
import { mkdtemp, open, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createRecordingStreamHandlers } from '../../desktop/electron/recording-stream.ts'
import { recordingCheckpoints } from './recording-checkpoints.mjs'
import { recordingDirectorySource } from './recording-directory-source.mjs'
import { startRecordingStream } from './recording-stream.mjs'

export const frame = label => Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413, label)])
export const mp3 = frames => Buffer.concat([...frames].map(frame))
const requests = { list: 0, active: 0, identity: 0, read: 0, readBytes: 0, chunk: 0 }

export async function fixture(t) {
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
  let losePublish = false
  let publishedCount = 0
  let fault
  const fail = where => {
    if (fault !== where) return
    fault = undefined
    throw Object.assign(new Error('Synthetic SAF failure'), { code: 'recording_directory_unavailable' })
  }
  let beforeSnapshot
  let duringRead
  let accepted = 0
  const entries = ids => [...files.values()].filter(file => !ids || ids.includes(file.id))
  const put = (data, id = 'same.mp3', inode = 'original') => {
    time += 2_001; generation += 1; files.set(id, { id, data, size: data.length, time, inode })
  }
  const sample = id => {
    fail('snapshot')
    counts.identity += 1
    const before = beforeSnapshot
    beforeSnapshot = undefined
    before?.()
    const file = files.get(id)
    return { identity: file.inode, size: file.size, time: file.time }
  }
  const makeSource = () => recordingDirectorySource({
    checkpoint: recordingCheckpoints(join(dir, 'observations')),
    version: async () => { fail('version'); return generation },
    snapshot: async (_proof, id) => sample(id),
    list: async () => { fail('list'); counts.list += 1; return entries() },
    active: async (_proof, ids) => { counts.active += 1; return entries(ids) },
    read: async (_proof, id, offset, length) => {
      fail('read')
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
      if (method === 'publish') {
        publishedCount += 1
        if (losePublish) { losePublish = false; throw new Error('lost publish ACK after write') }
      }
      if (loseAck && method === 'chunk') { loseAck = false; throw new Error('lost ACK after write') }
      return reply.result
    },
  })
  let stream = makeStream()
  t.after(() => stream.stop())
  return {
    counts, reports, events, proof,
    async corruptStage(offset) {
      const destination = join(output, ownerId)
      const names = (await readdir(destination)).filter(file => file.endsWith('.mp3.pending'))
      if (names.length !== 1) throw new Error('Expected exactly one staged recording')
      const file = await open(join(destination, names[0]), 'r+')
      try {
        const byte = Buffer.alloc(1)
        if ((await file.read(byte, 0, 1, offset)).bytesRead !== 1) throw new Error('No staged byte at this position')
        byte[0] ^= 1
        await file.write(byte, 0, 1, offset)
        await file.sync()
      } finally { await file.close() }
    },
    transfers: () => recordingCheckpoints(join(dir, 'transfers')).list(proof),
    losePublish() { losePublish = true },
    publishedCount: () => publishedCount,
    failOnce(where) { fault = where },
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
