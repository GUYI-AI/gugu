import { randomUUID } from 'node:crypto'

const RESCAN_MS = 15_000
const QUIET_MS = 30_000
const baseline = (file, now) => ({ sourceId: file.id, generation: randomUUID(), size: file.size, time: file.time,
  eligible: false, present: true, changedAt: now, startedAt: file.time || now })
const missing = (previous) => ({ ...previous, present: false, eligible: false })
const identityOf = proof => JSON.stringify([proof.ownerId, proof.epoch, proof.target])
const changed = (file, previous) => file.size !== previous.size || file.time !== previous.time
const replaced = (file, previous) => !previous?.present || !previous.generation || file.size < previous.size
  || (file.size === previous.size && file.time !== previous.time)

function handle(row, proof, persist, read, now) {
  const quiet = now - row.changedAt >= QUIET_MS
  return {
    ownerId: proof.ownerId, epoch: proof.epoch, id: row.generation, startedAt: row.startedAt, consentedOffset: 0,
    revision: `${row.size}:${row.time}:${quiet}`, quiet,
    read: (offset, length, cancellation) => read(proof, row.sourceId, offset, length, cancellation, row.fileIdentity),
    invalidate: () => persist({ ...row, generation: randomUUID(), eligible: false, changedAt: now, startedAt: row.time || now }),
  }
}

async function observe(file, previous, { proof, signal, timestamp, persist, fileIdentity }) {
  if (replaced(file, previous)) { await persist(baseline(file, timestamp)); return }
  if (!changed(file, previous)) return
  let key
  try { key = await fileIdentity?.(proof, file.id, signal) }
  catch (error) {
    signal.throwIfAborted()
    if (error?.name === 'AbortError') throw error
    // A candidate may disappear between its directory row and the open file descriptor.
    await persist(missing(previous))
    return
  }
  const row = previous.fileIdentity && previous.fileIdentity !== key ? baseline(file, timestamp)
    : { ...previous, size: file.size, time: file.time, eligible: true, changedAt: timestamp }
  await persist({ ...row, fileIdentity: key })
}

/** Discover only inside the granted tree, and admit each file generation only after fresh observed growth. */
export function recordingDirectorySource({ checkpoint, list, read, version, active, fileIdentity, now = Date.now }) {
  let observed
  let scope
  let discoveryAt
  let lastVersion
  return async (proof, signal) => {
    const identity = identityOf(proof)
    const timestamp = now()
    if (identity !== scope) {
      observed = new Map((await checkpoint.list(proof)).map(row => [row.sourceId, row]))
      scope = identity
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
    const monitored = [...growing, ...recent].map(row => row.sourceId)
    const files = discover ? await list(proof, signal) : monitored.length ? await active(proof, monitored, signal) : []
    signal.throwIfAborted()
    const present = new Set()
    for (const file of files) {
      if (file.time && file.time < proof.enabledAt) continue
      present.add(file.id)
      await observe(file, observed.get(file.id), { proof, signal, timestamp, persist, fileIdentity })
    }
    const checked = discover ? [...observed.keys()] : monitored
    for (const id of checked) {
      const row = observed.get(id)
      if (row?.present && !present.has(id)) await persist(missing(row))
    }
    if (discover) { lastVersion = currentVersion; discoveryAt = timestamp }
    return [...observed.values()].filter(row => row.present && row.eligible)
      .map(row => handle(row, proof, persist, read, timestamp))
  }
}
