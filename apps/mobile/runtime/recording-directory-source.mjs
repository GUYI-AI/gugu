import { randomUUID } from 'node:crypto'

const RESCAN_MS = 15_000
const QUIET_MS = 30_000
const baseline = (file, now) => ({ sourceId: file.id, generation: randomUUID(), size: file.size, time: file.time,
  eligible: false, present: true, changedAt: now, startedAt: file.time || now })
const missing = (previous) => ({ ...previous, present: false, eligible: false })
const identityOf = proof => JSON.stringify([proof.ownerId, proof.epoch, proof.target])
const changed = (file, previous) => file.size !== previous.size || file.time !== previous.time
const canContinue = (sample, previous) => previous?.present && previous.generation
  && previous.fileIdentity === sample.identity && sample.size >= previous.size
const unchangedListing = (file, old) => old?.present && old.fileIdentity && old.listedSize === file.size && old.listedTime === file.time

function handle(row, proof, persist, read, snapshot, now) {
  const quiet = now - row.changedAt >= QUIET_MS
  return {
    ownerId: proof.ownerId, epoch: proof.epoch, id: row.generation, startedAt: row.startedAt, consentedOffset: 0,
    revision: `${row.size}:${row.time}:${quiet}`, quiet,
    captureSize: row.size, metadataOnly: row.metadataOnly,
    contentRevision: `${row.size}:${row.time}`,
    read: (offset, length, cancellation) => read(proof, row.sourceId, offset, Math.min(length, Math.max(0, row.size - offset)), cancellation, row.fileIdentity, row.size),
    stillCurrent: async (signal, exact = false) => {
      const sample = await snapshot(proof, row.sourceId, signal)
      if (sample?.identity !== row.fileIdentity || sample.size < row.size) return false
      return !exact || (sample.size === row.size && sample.time === row.time)
    },
    invalidate: () => persist({ ...row, generation: randomUUID(), eligible: false, changedAt: now, startedAt: row.time || now }),
  }
}

async function takeSample({ proof, signal, snapshot }, id) {
  try { return await snapshot(proof, id, signal) }
  catch (error) {
    signal.throwIfAborted()
    if (error?.name === 'AbortError') throw error
    return null
  }
}

async function observe(file, previous, context) {
  const { timestamp, persist, proof, signal, retry } = context
  if (!retry.has(file.id) && unchangedListing(file, previous)) return
  const sample = await takeSample(context, file.id)
  signal.throwIfAborted()
  if (!sample?.identity || !Number.isSafeInteger(sample.size) || sample.size < 0) {
    retry.add(file.id)
    return
  }
  retry.delete(file.id)
  if (sample.time && sample.time < proof.enabledAt) {
    if (previous?.present) await persist(missing(previous))
    return
  }
  const same = canContinue(sample, previous)
  const current = { id: file.id, size: sample.size, time: sample.time }
  const fresh = !same
  const row = fresh ? baseline(current, timestamp)
    : { ...previous, ...changedMeasurement(current, previous, timestamp) }
  await persist({ ...row, fileIdentity: sample.identity, listedSize: file.size, listedTime: file.time })
}

function changedMeasurement(current, previous, timestamp) {
  if (!changed(current, previous)) return {}
  const grew = current.size > previous.size
  return { size: current.size, time: current.time, eligible: grew || previous.eligible,
    metadataOnly: !grew && previous.eligible, changedAt: timestamp }
}

/** Discover only inside the granted tree, and admit each file generation only after fresh observed growth. */
export function recordingDirectorySource({ checkpoint, list, read, version, active, snapshot, now = Date.now }) {
  let observed
  let scope
  let discoveryAt
  let lastVersion
  let retry = new Set()
  return async (proof, signal) => {
    const identity = identityOf(proof)
    const timestamp = now()
    if (identity !== scope) {
      observed = new Map((await checkpoint.list(proof)).map(row => [row.sourceId, row]))
      scope = identity
      retry = new Set()
      discoveryAt = undefined
    }
    const persist = async row => {
      signal.throwIfAborted()
      await checkpoint.save(proof, row)
      signal.throwIfAborted()
      observed.set(row.sourceId, row)
    }
    const currentVersion = await version?.(proof, signal)
    const discover = !version || discoveryAt === undefined || currentVersion !== lastVersion || timestamp - discoveryAt >= RESCAN_MS
    const rows = [...observed.values()]
    const growing = rows.filter(row => row.present && row.eligible && timestamp - row.changedAt <= QUIET_MS)
    const recent = rows.filter(row => row.present && !row.eligible && timestamp - row.changedAt < 6_000)
      .sort((a, b) => b.startedAt - a.startedAt).slice(0, 8)
    const monitored = [...new Set([...growing, ...recent].map(row => row.sourceId).concat([...retry]))]
    const files = discover ? await list(proof, signal) : monitored.length ? await active(proof, monitored, signal) : []
    signal.throwIfAborted()
    const present = new Set()
    for (const file of files) {
      present.add(file.id)
      await observe(file, observed.get(file.id), { proof, signal, timestamp, persist, snapshot, retry })
    }
    const checked = discover ? [...new Set([...observed.keys(), ...retry])] : monitored
    for (const id of checked) {
      const row = observed.get(id)
      if (!present.has(id)) {
        retry.delete(id)
        if (row?.present) await persist(missing(row))
      }
    }
    if (discover) { lastVersion = currentVersion; discoveryAt = timestamp }
    return [...observed.values()].filter(row => row.present && row.eligible)
      .map(row => retry.has(row.sourceId) ? { ownerId: proof.ownerId, epoch: proof.epoch, id: row.generation, paused: true }
        : handle(row, proof, persist, read, snapshot, timestamp))
  }
}
