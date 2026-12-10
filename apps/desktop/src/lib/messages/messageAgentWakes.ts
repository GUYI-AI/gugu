import { onLink } from '../connection/connectionOwner'
import { createReadClock } from '../connection/readClock'
import { loadMessageAgentWakes } from '../chatMessageRevalidation'
import { rendererLogger } from '../log'

// @@@agent-wakes - the server writes a message's wakes with the message and never changes them, so the signed-in
// account keeps one answer per message for every view that shows it (the only cache of them). The account's owner
// (accountStartBeat) forgets it on sign-out / account switch. A read that fails is logged; those messages stay without
// a receipt ring and go on the read clock (@@@read-clock: 1 / 2 / 5 / 10 / 30 s while the link is up; at once when it
// comes back). Messages that failed together are read again together.
const known = new Map<string, ReadonlySet<string>>()
const pending = new Set<string>()
const listeners = new Set<() => void>()
let account = 0
let again: string[] = []
const clock = createReadClock<string>((id) => {
  again.push(id)
  if (again.length === 1) queueMicrotask(() => { const ids = again; again = []; requestMessageAgentWakes(ids) })
})
onLink((link) => { if (link === 'up') clock.back() })
const log = rendererLogger('chat/agent-wakes')

function changed(): void {
  for (const listener of [...listeners]) listener()
}

export function subscribeMessageAgentWakes(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Ask for the wakes of these messages; known, pending and ones on their clock are not asked again. */
export function requestMessageAgentWakes(ids: readonly string[]): void {
  const wanted = ids.filter((id) => !known.has(id) && !pending.has(id) && !clock.waiting(id))
  if (wanted.length === 0) return
  for (const id of wanted) pending.add(id)
  const asked = account
  void loadMessageAgentWakes(wanted).then((loaded) => {
    if (asked !== account) return
    for (const id of wanted) clock.answered(id)
    for (const [id, agents] of loaded) known.set(id, agents)
  }, (error: unknown) => {
    if (asked !== account) return
    log.error({ error: String(error), count: wanted.length }, 'message recipients could not be read')
    for (const id of wanted) clock.failed(id)
  }).finally(() => {
    if (asked !== account) return
    for (const id of wanted) pending.delete(id)
    changed()
  })
}

/** Sign-out / account switch: the next account starts with nothing known, nothing pending and nothing failed. */
export function forgetMessageAgentWakes(): void {
  account += 1
  clock.stop()
  again = []
  known.clear()
  pending.clear()
  changed()
}

/** The known wakes among these messages, as a key that only changes when that set does. */
export function knownMessageAgentWakesKey(ids: readonly string[]): string {
  return ids.filter((id) => known.has(id)).join(',')
}

export function knownMessageAgentWakes(id: string): ReadonlySet<string> | undefined {
  return known.get(id)
}
