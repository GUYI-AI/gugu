import type { NotificationEntry } from '@/lib/notification-center'

/**
 * @@@bell-error-groups - agents that fail at about the same time are one line in the bell (shuxue 12-18, plan A): agent
 * errors within GROUP_WINDOW_MS of the newest of them, two or more, fold into one group placed where its newest member
 * is. Anything else (a wait, a card, a request) is never folded. Entries stay as they are in the centre: a group is only
 * how the list draws them. A group is named by its oldest member: errors come in bursts, and a newer one joining a group
 * the person has open must not close it under their eyes. (A newer error can still cut the older errors differently,
 * since runs are cut from the newest; that is not covered here.)
 */
export const GROUP_WINDOW_MS = 2 * 60_000

export type BellItem =
  | { kind: 'entry'; entry: NotificationEntry; member?: string }
  | { kind: 'group'; key: string; entries: NotificationEntry[] }

const isAgentError = (entry: NotificationEntry) => entry.kind === 'agent' && entry.tone === 'error' && entry.at > 0

/** `shown` is newest first; `expanded` holds the keys of the groups drawn open (their members follow, marked `member`). */
export function bellItems(shown: readonly NotificationEntry[], expanded: ReadonlySet<string>): BellItem[] {
  const groupOf = new Map<string, NotificationEntry[]>()
  let run: NotificationEntry[] = []
  const close = () => { if (run.length > 1) for (const entry of run) groupOf.set(entry.key, run); run = [] }
  for (const entry of shown.filter(isAgentError)) {
    if (run.length && run[0]!.at - entry.at > GROUP_WINDOW_MS) close()
    run.push(entry)
  }
  close()
  const items: BellItem[] = []
  for (const entry of shown) {
    const group = groupOf.get(entry.key)
    if (!group) { items.push({ kind: 'entry', entry }); continue }
    if (group[0] !== entry) continue
    const key = `group:${group[group.length - 1]!.key}`
    items.push({ kind: 'group', key, entries: group })
    if (expanded.has(key)) for (const member of group) items.push({ kind: 'entry', entry: member, member: key })
  }
  return items
}
