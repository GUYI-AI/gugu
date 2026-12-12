import { readFileSync } from 'node:fs'

// Restore-keys prefer the newest creation time within a compatible prefix and archive version.
const snapshotKey = /^(vitest-v1-Linux-(?:X64|ARM64)-\d+\.\d+\.\d+-[a-f0-9]{64}-shards-3-[123]-)[a-f0-9]{40}$/
const groups = new Map()
const pages = JSON.parse(readFileSync(0, 'utf8'))
for (const { actions_caches: caches } of pages) {
  for (const { ref, key, version, id, created_at: createdAt } of caches) {
    if (ref !== 'refs/heads/dev' || !Number.isSafeInteger(id) || id <= 0) continue
    const prefix = snapshotKey.exec(key)?.[1]
    const created = Date.parse(createdAt)
    if (!prefix || !/^[a-f0-9]{64}$/.test(version) || !Number.isFinite(created)) continue
    const group = prefix + version
    if (!groups.has(group)) groups.set(group, new Map())
    groups.get(group).set(id, { created, id })
  }
}
for (const snapshots of groups.values()) {
  const newestFirst = [...snapshots.values()].sort((left, right) => right.created - left.created || right.id - left.id)
  for (const { id } of newestFirst.slice(3)) console.log(id)
}
