import { createHash, randomUUID } from 'node:crypto'
import { anySignal } from '../../../packages/core/src/shared/anySignal.ts'
import { wholeFrames } from './recording-frames.mjs'

const CHUNK_BYTES = 96 * 1024
const INTERVAL_MS = 2_000
const EDGE_BYTES = 64
const INTERRUPTED = 'recording_interrupted'
const sameConsent = (left, right) => left?.epoch === right?.epoch && left?.target === right?.target && left?.ownerId === right?.ownerId
const abortError = () => new DOMException('Recording sync stopped', 'AbortError')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const sourcedBy = (recording, proof) => recording.ownerId === proof.ownerId && recording.epoch === proof.epoch
const positionInfo = ({ id: recordingId, startedAt }) => ({ recordingId, startedAt })

async function edgeDigests(recording, start, end, signal) {
  const length = Math.min(end - start, EDGE_BYTES)
  const [head, tail] = await Promise.all([recording.read(start, length, signal), recording.read(end - length, length, signal)])
  if (head.length !== length || tail.length !== length) return null
  return { head: digest(head), tail: digest(tail) }
}

const sameEdges = (left, right) => left?.head === right?.head && left?.tail === right?.tail
const freshRow = recording => ({ id: randomUUID(), sourceId: recording.id, startedAt: recording.startedAt,
  start: recording.consentedOffset, offset: 0, aligned: false, pending: null, edges: null, blocks: [], done: false })
const moved = row => ({ ...row, offset: row.pending.end, aligned: true, edges: row.pending.edges, blocks: [...(row.blocks ?? []), { offset: row.offset, size: row.pending.end - row.offset, digest: row.pending.digest }], pending: null })
const isConflict = error => ['recording_missing', 'recording_conflict', INTERRUPTED].includes(error?.code)
const conflict = (code) => Object.assign(new Error(code), { code })

function tracked(files, row, replacement) {
  files.set(row.sourceId, replacement)
  return replacement
}

function stateForScope({ checkpoint, remote, proof, report, signal, authorize, now }) {
  const files = new Map()
  const errors = new Map()
  const revisions = new Map()
  const reconciled = new Set()
  let hydrated = false

  const save = async row => {
    signal.throwIfAborted()
    await checkpoint.save(proof, row)
    signal.throwIfAborted()
    tracked(files, row, row)
    return row
  }
  async function hydrate() {
    if (hydrated) return
    const rows = await checkpoint.list(proof)
    signal.throwIfAborted()
    for (const row of rows) tracked(files, row, row)
    hydrated = true
  }
  const call = async (method, row, extra) => {
    if (!await authorize()) throw abortError()
    signal.throwIfAborted()
    return remote(proof.target, method, { ...positionInfo(row), ...extra }, signal, authorize)
  }

  async function reconcile(row) {
    if (reconciled.has(row.id)) return row
    const status = await call('status', row)
    if (status.interrupted) throw conflict(INTERRUPTED)
    if (!status.exists && row.offset > 0) throw conflict('recording_missing')
    if (status.offset === row.offset && (row.offset === 0 || sameEdges(status.edges, row.edges))) {
      reconciled.add(row.id)
      return row
    }
    if (row.pending && status.offset === row.pending.end && sameEdges(status.edges, row.pending.edges)) {
      const next = await save(moved(row))
      reconciled.add(row.id)
      return next
    }
    throw conflict('recording_conflict')
  }

  async function interrupt(row, code) {
    if (row.offset || row.pending) await call('interrupt', row)
    await save({ ...row, done: true })
    report?.({ failed: true, code })
  }

  async function readChunk(recording, row) {
    const raw = Buffer.from(await recording.read(row.start + row.offset, CHUNK_BYTES, signal))
    const { data, partial, skip } = wholeFrames(raw, row.aligned || row.pending !== null, recording.finished)
    if (skip) row = await save({ ...row, start: row.start + skip })
    return { row, data, partial, more: raw.length === CHUNK_BYTES }
  }

  async function unchangedHistory(recording, row) {
    if (row.offset === 0) return true
    if (!row.blocks?.length) return false
    for (const block of row.blocks) {
      signal.throwIfAborted()
      const data = await recording.read(row.start + block.offset, block.size, signal)
      if (data.length !== block.size || digest(data) !== block.digest) return false
    }
    return true
  }

  async function resetRecording(recording, row) {
    await recording.invalidate?.()
    await interrupt(row, 'recording_rewritten')
  }

  async function transfer(recording, initial) {
    let row = await reconcile(initial)
    if (!await unchangedHistory(recording, row)) {
      await resetRecording(recording, row)
      return
    }
    const chunk = await readChunk(recording, row)
    row = chunk.row
    if (await finishOrWait(recording, row, chunk)) return chunk.more
    const data = row.pending ? chunk.data.subarray(0, row.pending.end - row.offset) : chunk.data
    if (row.pending && digest(data) !== row.pending.digest) {
      await resetRecording(recording, row)
      return
    }
    const end = row.offset + data.length
    const edges = await edgeDigests(recording, row.start, row.start + end, signal)
    if (!edges) throw conflict('recording_source_changed')
    if (digest(await recording.read(row.start + row.offset, data.length, signal)) !== digest(data)) throw conflict('recording_source_changed')
    if (!row.pending) row = await save({ ...row, tailWarned: false, pending: { end, edges, digest: digest(data) } })
    const received = await call('chunk', row, { offset: row.offset, data: data.toString('base64') })
    if (received.offset !== end) throw conflict('recording_conflict')
    await save(moved(row))
    report?.({ bytes: data.length, offset: end, recordingId: row.id })
    return chunk.more
  }

  async function finishOrWait(recording, row, { data, partial }) {
    if (data.length) return false
    if (recording.finished && partial) await interrupt(row, 'recording_incomplete_frame')
    else if (recording.finished) await save({ ...row, done: true })
    else if (recording.quiet && partial && !row.tailWarned) {
      await save({ ...row, tailWarned: true })
      report?.({ failed: true, code: 'recording_pending_frame', recordingId: row.id })
    }
    return true
  }

  async function one(sourceId, task) {
    const retry = errors.get(sourceId)
    if (retry && retry.until > now()) return
    try { await task(); errors.delete(sourceId) }
    catch (error) {
      if (signal.aborted || error?.name === 'AbortError') throw error
      const row = files.get(sourceId)
      if (row) reconciled.delete(row.id)
      const failures = (retry?.failures ?? 0) + 1
      errors.set(sourceId, { failures, until: now() + Math.min(30_000, INTERVAL_MS * 2 ** Math.min(failures - 1, 4)) })
      report?.({ failed: true, code: typeof error?.code === 'string' ? error.code : 'sync_failed' })
      if (row && isConflict(error)) await save({ ...row, done: true })
    }
  }

  return async recordings => {
    await hydrate()
    const active = new Set()
    for (const recording of recordings) {
      if (!sourcedBy(recording, proof)) continue
      active.add(recording.id)
      await one(recording.id, async () => {
        if (files.get(recording.id)?.done) return
        const row = files.get(recording.id) ?? await save(freshRow(recording))
        if (recording.revision !== undefined && !row.pending && revisions.get(recording.id) === recording.revision) return
        const more = await transfer(recording, row)
        if (!more && recording.revision !== undefined) revisions.set(recording.id, recording.revision)
      })
    }
    for (const row of files.values()) {
      if (!row.done && !active.has(row.sourceId)) await one(row.sourceId, () => interrupt(row, 'recording_source_lost'))
    }
  }
}

/** Consume verified generations from the selected SAF tree, not arbitrary public files. */
export function startRecordingStream({ ownerId, config, recordings, checkpoint, remote, signal: hostSignal, report, now = Date.now }) {
  const cancel = new AbortController()
  const host = anySignal([hostSignal, cancel.signal])
  let selected
  let scan
  let running = false
  let revision = 0
  let consent = new AbortController()

  const current = async () => {
    const value = await config()
    return value?.ownerId === ownerId && value.epoch && value.target ? value : null
  }

  function select(next) {
    if (sameConsent(next, selected)) return
    consent.abort(abortError())
    consent = new AbortController()
    selected = next
    if (!next) { scan = undefined; return }
    const signal = anySignal([host, consent.signal])
    scan = stateForScope({ checkpoint, remote, proof: next, report, signal, now, authorize: async () => sameConsent(await current(), next) })
  }

  const pulse = async () => {
    if (running || host.aborted) return
    running = true
    try {
      const admitted = revision
      const next = await current()
      if (admitted !== revision || host.aborted) return
      select(next)
      if (!selected) return
      const signal = anySignal([host, consent.signal])
      await scan(await recordings(selected, signal))
    } catch (error) {
      if (!host.aborted && error?.name !== 'AbortError') report?.({ failed: true, code: typeof error?.code === 'string' ? error.code : 'sync_failed' })
    } finally { running = false }
  }
  const timer = setInterval(() => { void pulse() }, INTERVAL_MS)
  timer.unref?.()
  return {
    pulse,
    invalidate() { revision += 1; select(null) },
    stop() { cancel.abort(abortError()); select(null); clearInterval(timer) },
  }
}
