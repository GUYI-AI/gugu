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

function handle(row, proof, persist, read, active, now) {
  const quiet = now - row.changedAt >= QUIET_MS
  return {
    ownerId: proof.ownerId, epoch: proof.epoch, id: row.generation, startedAt: row.startedAt, consentedOffset: 0,
    contentRevision: `${row.size}:${row.time}`, revision: `${row.size}:${row.time}:${quiet}`, quiet,
    read: (offset, length, cancellation) => read(proof, row.sourceId, offset, length, cancellation, row.fileIdentity),
    stillCurrent: active && (async signal => {
      const [entry] = await active(proof, [row.sourceId], signal)
      return entry?.id === row.sourceId && entry.size === row.size && entry.time === row.time
    }),
    invalidate: () => persist({ ...row, generation: randomUUID(), eligible: false, changedAt: now, startedAt: row.time || now }),
  }
}

async function identify(file, { proof, signal, fileIdentity }) {
  if (!fileIdentity) return undefined
  try { return await fileIdentity(proof, file.id, signal) }
  catch (error) {
    signal.throwIfAborted()
    if (error?.name === 'AbortError') throw error
    // The SAF row can disappear before its descriptor opens.
    return null
  }
}

async function observe(file, previous, context) {
  const { timestamp, persist, fileIdentity } = context
  if (!replaced(file, previous) && !changed(file, previous)) return
  const key = await identify(file, context)
  const first = replaced(file, previous) || (fileIdentity && (!previous.fileIdentity || previous.fileIdentity !== key))
  if (first) {
    await persist({ ...baseline(file, timestamp), fileIdentity: key })
    return
  }
  await persist({ ...previous, size: file.size, time: file.time, eligible: true, changedAt: timestamp, fileIdentity: key })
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
      .map(row => handle(row, proof, persist, read, active, timestamp))
  }
}
