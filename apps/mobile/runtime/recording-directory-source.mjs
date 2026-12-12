/** Provider returns only immediate children of the explicit, read-only tree and filters the native consent baseline. */
export function recordingDirectorySource({ checkpoint, list, read }) {
  let observed
  let scope
  return async (proof, signal) => {
    const identity = JSON.stringify([proof.ownerId, proof.epoch, proof.target])
    const files = await list(proof, signal)
    signal.throwIfAborted()
    if (identity !== scope) {
      observed = new Map((await checkpoint.list(proof)).map(row => [row.sourceId, row]))
      scope = identity
    }
    const result = []
    for (const file of files) {
      if (file.time && file.time < proof.enabledAt) continue
      const previous = observed.get(file.id)
      const growth = previous && file.size > previous.size
      const row = { sourceId: file.id, size: file.size, eligible: Boolean(growth || previous?.eligible),
        startedAt: previous?.startedAt ?? (file.time || Date.now()) }
      if (!previous || previous.size !== row.size || previous.eligible !== row.eligible) {
        await checkpoint.save(proof, row)
        signal.throwIfAborted()
        observed.set(file.id, row)
      }
      // One sighting is never sufficient to admit a file. Do not open copies which never grow.
      if (!row.eligible) continue
      result.push({
        ownerId: proof.ownerId, epoch: proof.epoch, id: file.id, startedAt: row.startedAt, consentedOffset: 0,
        revision: `${file.size}:${file.time}`, read: (offset, length, cancellation) => read(proof, file.id, offset, length, cancellation),
      })
    }
    return result
  }
}
