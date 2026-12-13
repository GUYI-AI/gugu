/** The waiting messages the host holds and what an older runtime still queues drain apart: a reorder splits by owner. */
export function sessionSendQueueOrder(current: readonly string[], hosted: ReadonlySet<string>, next: readonly string[]): { hosted: string[]; runtime: string[] } | null {
  if (next.length !== current.length || new Set(next).size !== next.length || next.some(id => !current.includes(id))) return null
  // A cross-owner drag cannot reorder execution atomically. Keep the existing row positions without a toast.
  if (next.some((id, index) => hosted.has(id) !== hosted.has(current[index]!))) return null
  return { hosted: next.filter(id => hosted.has(id)), runtime: next.filter(id => !hosted.has(id)) }
}
