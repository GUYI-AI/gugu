/** A short, stable suffix only for names that collide. Never disambiguate a teammate by exposing an email. */
export function teamMapLabels(items: readonly { id: string; name: string }[], fallback: string): Map<string, string> {
  const names = new Map<string, string[]>()
  for (const item of items) {
    const name = item.name.trim() || fallback
    const peers = names.get(name)
    if (peers) peers.push(item.id)
    else names.set(name, [item.id])
  }
  const labels = new Map<string, string>()
  for (const [name, ids] of names) {
    if (ids.length === 1) { labels.set(ids[0]!, name); continue }
    const repeated = new Set<string>(), seen = new Set<string>()
    for (const id of ids) { const suffix = id.slice(-6); if (seen.has(suffix)) repeated.add(suffix); seen.add(suffix) }
    for (const id of ids) { const suffix = id.slice(-6); labels.set(id, name + ' · ' + (repeated.has(suffix) ? id : suffix)) }
  }
  return labels
}
