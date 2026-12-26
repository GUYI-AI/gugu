/** A call reports every 4 s; one that stopped for this long is gone. */
export const VOICE_CALL_LEASE_MS = 15_000

/**
 * One voice call at a time: a call seen for the first time replaces the live one, and the replaced one is told so when it
 * reports next, never taken for a new call. A replaced id is kept until that call ends or its lease runs out, and at
 * least while the call that replaced it is live.
 */
export function oneVoiceCall() {
  let live: { id: string; until: number } | undefined
  const replaced = new Map<string, number>()
  const alive = () => !!live && Date.now() < live.until
  function isReplaced(id: string): boolean {
    if (!alive()) for (const [old, until] of replaced) if (Date.now() >= until) replaced.delete(old)
    return replaced.has(id)
  }
  /** The call goes on; false once another call replaced it. */
  function report(id: string): boolean {
    if (isReplaced(id)) return false
    if (live && live.id !== id && alive()) replaced.set(live.id, Date.now() + VOICE_CALL_LEASE_MS)
    live = { id, until: Date.now() + VOICE_CALL_LEASE_MS }
    return true
  }
  /** The call is over; false when another call had replaced it. */
  function end(id: string): boolean {
    const wasReplaced = isReplaced(id)
    replaced.delete(id)
    if (live?.id === id) live = undefined
    return !wasReplaced
  }
  return {
    isReplaced, report, end,
    /** Tells the call's session, unless it was replaced. Only a call its session takes replaces the live one. */
    async announce(id: string, active: boolean, tell: () => Promise<boolean>): Promise<boolean | 'replaced'> {
      if (active ? isReplaced(id) : !end(id)) return 'replaced'
      const taken = await tell()
      return active && taken && !report(id) ? 'replaced' : taken
    },
  }
}
