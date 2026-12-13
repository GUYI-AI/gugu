import { createHash, randomUUID } from 'node:crypto'
import { anySignal } from '../../../packages/core/src/shared/anySignal.ts'
import { ID3V1_BYTES, isId3v1Trailer, matchesId3v2Range, wholeFrames } from './recording-frames.mjs'

const CHUNK_BYTES = 96 * 1024
const INTERVAL_MS = 2_000
const EDGE_BYTES = 64
const VERIFY_READS_PER_SCAN = 8
const INTERRUPTED = 'recording_interrupted'
const DIRECTORY_STATUS = 'directory-status'
const DIRECTORY_UNAVAILABLE = 'recording_directory_unavailable'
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
const needsRecovery = row => row.tailWarned || row.recoveryNeeded
const moved = row => ({ ...row, offset: row.pending.end, aligned: true, edges: row.pending.edges, blocks: [...(row.blocks ?? []), { offset: row.offset, size: row.pending.end - row.offset, digest: row.pending.digest }], pending: null })
function receiptProof(row, includePending = false) {
  const hash = createHash('sha256')
  for (const block of row.blocks) hash.update(block.digest, 'hex')
  if (includePending) hash.update(row.pending.digest, 'hex')
  return hash.digest('hex')
}

const isConflict = error => ['recording_missing', 'recording_conflict', INTERRUPTED].includes(error?.code)
const conflict = (code) => Object.assign(new Error(code), { code })

function tracked(files, row, replacement) {
  files.set(row.sourceId, replacement)
  return replacement
}

async function verifyRanges(recording, row, index, limit, signal) {
  const blocks = row.blocks
  for (let read = 0; read < VERIFY_READS_PER_SCAN && index < limit; read += 1) {
    signal.throwIfAborted()
    const start = blocks[index].offset
    let end = index + 1
    while (end < limit && blocks[end].offset + blocks[end].size - start <= CHUNK_BYTES) end += 1
    const size = blocks[end - 1].offset + blocks[end - 1].size - start
    const data = await recording.read(row.start + start, size, signal)
    if (data.length !== size || !matchingBlocks(data, blocks, index, end, start)) return null
    index = end
  }
  return index
}

function matchingBlocks(data, blocks, index, end, start) {
  for (let block = index; block < end; block += 1) {
    const { offset, size, digest: expected } = blocks[block]
    if (digest(data.subarray(offset - start, offset - start + size)) !== expected) return false
  }
  return true
}

function stateForScope({ checkpoint, remote, proof, report: emit, signal, authorize, now }) {
  const report = event => emit?.({ ...event, epoch: proof.epoch })
  const files = new Map()
  const errors = new Map()
  const revisions = new Map()
  const reconciled = new Set()
  const verifications = new Map()
  const audited = new Map()
  let hydrated = false
  let directoryUnavailable = false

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
    for (const row of rows) {
      if (row.sourceId === DIRECTORY_STATUS) directoryUnavailable = row.unavailable
      else tracked(files, row, row)
    }
    hydrated = true
  }
  async function directoryStatus(unavailable) {
    if (directoryUnavailable === unavailable) return
    signal.throwIfAborted()
    await checkpoint.save(proof, { sourceId: DIRECTORY_STATUS, unavailable })
    signal.throwIfAborted()
    directoryUnavailable = unavailable
    report({ directory: true, ...(unavailable ? { failed: true, code: DIRECTORY_UNAVAILABLE } : {}) })
  }

  const call = async (method, row, extra) => {
    if (!await authorize()) throw abortError()
    signal.throwIfAborted()
    return remote(proof.target, method, { ...positionInfo(row), ...extra }, signal, authorize)
  }

  async function acknowledge(row) {
    const next = await save(moved(row))
    report({ bytes: next.offset - row.offset, offset: next.offset, recordingId: row.id })
    return next
  }

  async function reconcile(row) {
    if (reconciled.has(row.id)) return row
    const status = await call('status', row)
    if (status.interrupted) throw conflict(INTERRUPTED)
    if (!status.exists && row.offset > 0) throw conflict('recording_missing')
    if (status.offset === row.offset && (row.offset === 0 || status.proof === receiptProof(row))) {
      reconciled.add(row.id)
      return row
    }
    if (row.pending && status.offset === row.pending.end && status.proof === receiptProof(row, true)) {
      const next = await acknowledge(row)
      reconciled.add(row.id)
      return next
    }
    throw conflict('recording_conflict')
  }

  async function interrupt(row, code) {
    if (row.offset || row.pending) await call('interrupt', row)
    await save({ ...row, done: true })
    report({ failed: true, code, recordingId: row.id, terminal: true })
  }

  async function readChunk(recording, row) {
    const readOffset = row.start + row.offset
    const raw = Buffer.from(await recording.read(readOffset, CHUNK_BYTES, signal))
    const { data, partial, skip } = wholeFrames(raw, row.aligned || row.pending !== null, recording.finished)
    if (skip) row = await save({ ...row, start: row.start + skip })
    const atCapturedEnd = readOffset + raw.length === recording.captureSize
    const trailer = recording.quiet && atCapturedEnd && (row.aligned || data.length > 0)
      && isId3v1Trailer(raw.subarray(skip + data.length))
    return { row, data, partial: partial && !trailer, more: raw.length === CHUNK_BYTES }
  }

  async function atAudioEnd(recording, row, offset) {
    if (!recording.quiet || !offset) return false
    if (recording.metadataOnly && row.start && !matchesId3v2Range(await recording.read(0, 10, signal), row.start)) return false
    const audioEnd = row.start + offset
    const remaining = recording.captureSize - audioEnd
    if (!remaining) return true
    if (!(row.aligned || row.pending) || remaining !== ID3V1_BYTES) return false
    return isId3v1Trailer(Buffer.from(await recording.read(audioEnd, ID3V1_BYTES, signal)))
  }

  function auditFresh(recording, row) {
    const completed = audited.get(row.id)
    return completed?.revision === recording.contentRevision && completed?.offset === row.offset
  }

  function reusableAudit(row, revision, resumeMetadata) {
    return revision === null || (row.publishedOffset === row.offset && !needsRecovery(row) && !resumeMetadata)
  }

  async function verifyHistory(recording, row, resumeMetadata) {
    if (row.offset === 0 || (row.publishedOffset === row.offset && !needsRecovery(row) && !recording.metadataOnly)) return 'checked'
    if (!row.blocks?.length) return 'rewritten'
    const auditSnapshot = resumeMetadata || (!row.pending && await atAudioEnd(recording, row, row.offset))
    const revision = auditSnapshot ? recording.contentRevision : null
    if (reusableAudit(row, revision, resumeMetadata) && auditFresh(recording, row)) return 'checked'
    const previous = verifications.get(row.id)
    const prior = previous?.revision === revision ? previous
      : { revision, sample: recording.contentRevision, index: 0, limit: row.blocks.length }
    const index = await verifyRanges(recording, row, prior.index, prior.limit, signal)
    if (index === null) return 'rewritten'
    if (index < prior.limit) {
      verifications.set(row.id, { ...prior, index })
      return 'pending'
    }
    verifications.delete(row.id)
    if (prior.sample === recording.contentRevision && prior.limit === row.blocks.length) {
      audited.set(row.id, { revision: prior.sample, offset: row.offset })
    }
    return revision === null ? 'checked' : 'verified'
  }

  async function safeBoundary(recording, row) {
    if (!row.offset) return true
    const observed = await edgeDigests(recording, row.start, row.start + row.offset, signal)
    return observed !== null && sameEdges(observed, row.edges)
  }

  async function publishVerified(recording, row) {
    // SAF has no recording-close event; quiet is an immutable verified snapshot, not completion.
    if (!await recording.stillCurrent(signal, true)) return
    if (row.publishedOffset !== row.offset) {
      const reply = await call('publish', row, { offset: row.offset, proof: receiptProof(row) })
      if (reply.offset !== row.offset) throw conflict('recording_conflict')
    }
    await save({ ...row, publishedOffset: row.offset, tailWarned: false, recoveryNeeded: false })
    if (needsRecovery(row)) report({ bytes: 0, offset: row.offset, recordingId: row.id, frameComplete: true })
  }

  async function resetRecording(recording, row) {
    await recording.invalidate?.()
    await interrupt(row, 'recording_rewritten')
  }

  function auditOutstanding(recording, row) {
    return recording.contentRevision !== undefined && row.offset !== 0 && row.publishedOffset !== row.offset && !auditFresh(recording, row)
  }

  async function transfer(recording, initial) {
    let row = await reconcile(initial)
    const resumeMetadata = recording.metadataOnly && row.pending
      && await atAudioEnd(recording, row, row.pending.end)
    const history = await verifyHistory(recording, row, resumeMetadata)
    if (history === 'rewritten' || !await safeBoundary(recording, row)) {
      await resetRecording(recording, row)
      return
    }
    if (resumeMetadata && (history === 'verified' || !row.offset)) {
      // Resume only the previously registered final fragment, never new bytes inferred from metadata.
      const data = Buffer.from(await recording.read(row.start + row.offset, row.pending.end - row.offset, signal))
      await stageChunk(recording, row, { data, partial: false, more: false }, true)
      return true
    }
    if (history === 'verified') {
      await publishVerified(recording, row)
      return true
    }
    // With equal length, pause new uploads; only a verified pending receipt can be retried.
    if (recording.metadataOnly) return history === 'pending' || auditOutstanding(recording, row)
    // Historical audit and receipt are separate. Pending fragments stay invisible to
    // playback and never wait for a whole-prefix sweep to be received.
    const chunk = await readChunk(recording, row)
    row = chunk.row
    if (await finishOrWait(recording, row, chunk)) return keepScanning(recording, row, chunk, history)
    const next = await stageChunk(recording, row, chunk)
    return !next || keepScanning(recording, next, chunk, history)
  }

  function keepScanning(recording, row, chunk, history) {
    return chunk.more || history === 'pending' || auditOutstanding(recording, row)
  }

  async function stageChunk(recording, row, chunk, exactSnapshot = false) {
    const data = row.pending ? chunk.data.subarray(0, row.pending.end - row.offset) : chunk.data
    if (row.pending && digest(data) !== row.pending.digest) {
      await resetRecording(recording, row)
      return
    }
    const end = row.offset + data.length
    const edges = await edgeDigests(recording, row.start, row.start + end, signal)
    if (!edges) throw conflict('recording_source_changed')
    if (digest(await recording.read(row.start + row.offset, data.length, signal)) !== digest(data)) throw conflict('recording_source_changed')
    if (exactSnapshot && !sameEdges(edges, row.pending.edges)) throw conflict('recording_source_changed')
    if (recording.stillCurrent && !await recording.stillCurrent(signal, exactSnapshot)) return
    if (!row.pending) row = await save({ ...row, pending: { end, edges, digest: digest(data) } })
    const received = await call('chunk', row, { offset: row.offset, data: data.toString('base64') })
    if (received.offset !== end) throw conflict('recording_conflict')
    const next = await acknowledge(row)
    if (chunk.partial && !chunk.more) await noteTail(recording, next)
    return next
  }

  async function finishOrWait(recording, row, { data, partial }) {
    if (data.length) return false
    if (recording.finished && partial) await interrupt(row, 'recording_incomplete_frame')
    else if (recording.finished) await save({ ...row, done: true })
    else if (partial) await noteTail(recording, row)
    return true
  }

  async function noteTail(recording, row) {
    if (!recording.quiet || row.tailWarned) return
    await save({ ...row, tailWarned: true })
    report({ failed: true, code: 'recording_pending_frame', recordingId: row.id })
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
      const terminal = Boolean(row && isConflict(error))
      report({ failed: true, code: typeof error?.code === 'string' ? error.code : 'sync_failed', recordingId: row?.id, terminal })
      if (terminal) await save({ ...row, done: true })
      else if (row && !row.recoveryNeeded) await save({ ...row, recoveryNeeded: true })
    }
  }

  return async loadRecordings => {
    await hydrate()
    let recordings
    try { recordings = await loadRecordings() }
    catch (error) {
      if (error?.code !== DIRECTORY_UNAVAILABLE) throw error
      await directoryStatus(true)
      return
    }
    await directoryStatus(false)
    const active = new Set()
    for (const recording of recordings) {
      if (!sourcedBy(recording, proof)) continue
      active.add(recording.id)
      if (recording.paused) continue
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
      await scan(() => recordings(selected, signal))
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
