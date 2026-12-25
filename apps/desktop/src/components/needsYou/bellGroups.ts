import type { NotificationEntry } from '@/lib/notification-center'

/**
 * @@@bell-lines - one line per who and what: entries of the bell that say the same thing about the same one are drawn as
 * one line, placed where its newest is, with how many there are (`folded` holds the older ones). The same thing is:
 *   - an agent's error: that agent's errors, however far apart (was: only within two minutes, shuxue 12-18);
 *   - an agent's wait: that session's waits (two sessions waiting are two lines);
 *   - a message not delivered: that chat;
 *   - a card: that card's key (an agent program's update keeps its newest version only).
 * Anything else (a request, a password request) is its own line.
 *
 * @@@bell-error-groups - agents that fail at about the same time are one line (shuxue 12-18, plan A): error lines whose
 * newest is within GROUP_WINDOW_MS of the newest of them, of two or more agents, make a group, counted in agents. Entries
 * stay as they are in the centre: lines and groups are only how the list draws them. A group is named by its oldest entry:
 * errors come in bursts, and a newer one joining a group the person has open must not close it under their eyes.
 */
export const GROUP_WINDOW_MS = 2 * 60_000

/** One line: its newest entry, and the older ones that say the same, newest first. */
export type BellLine = { entry: NotificationEntry; folded: NotificationEntry[] }

export type BellItem =
  | ({ kind: 'entry'; member?: string } & BellLine)
  | { kind: 'group'; key: string; entries: NotificationEntry[]; agents: BellLine[] }

const isAgentError = (entry: NotificationEntry) => entry.kind === 'agent' && entry.tone === 'error' && entry.at > 0
// An entry that names no agent is its own: errors are folded by who failed, never by what is missing.
export const agentOf = ({ agent, key }: NotificationEntry) => agent?.userId ?? (agent ? `${agent.deviceId}/${agent.sessionId}` : key)

function lineKey(entry: NotificationEntry): string {
  if (entry.kind === 'agent' && entry.agent) {
    return entry.tone === 'error' ? `error:${agentOf(entry)}:${entry.detail ?? ''}` : `wait:${entry.agent.deviceId}/${entry.agent.sessionId}`
  }
  if (entry.chatId) return `undelivered:${entry.chatId}`
  if (entry.kind === 'card') {
    // `card:<notice key>@<when>`; a card sent without a key (`notice#n`) is a thing of its own.
    const notice = entry.key.slice('card:'.length, entry.key.lastIndexOf('@'))
    if (!notice.startsWith('notice#')) return `card:${notice}`
  }
  return entry.key
}

/** What opening a line reads: a line's entries; a group's, all of its lines' (juma4 12-19: an agent's line reads only its own). */
export const readOnOpen = (item: BellItem): NotificationEntry[] =>
  item.kind === 'group' ? item.entries : [item.entry, ...item.folded]

/** `shown` is newest first; `expanded` holds the keys of the groups drawn open (their agents follow, marked `member`). */
export function bellItems(shown: readonly NotificationEntry[], expanded: ReadonlySet<string>): BellItem[] {
  const byKey = new Map<string, BellLine>()
  for (const entry of shown) {
    const key = lineKey(entry)
    const line = byKey.get(key)
    if (line) line.folded.push(entry)
    else byKey.set(key, { entry, folded: [] })
  }
  const lines = [...byKey.values()]
  const groupOf = new Map<BellLine, BellLine[]>()
  let run: BellLine[] = []
  const close = () => { if (new Set(run.map(line => agentOf(line.entry))).size > 1) for (const line of run) groupOf.set(line, run); run = [] }
  for (const line of lines.filter(line => isAgentError(line.entry))) {
    if (run.length && run[0]!.entry.at - line.entry.at > GROUP_WINDOW_MS) close()
    run.push(line)
  }
  close()
  const items: BellItem[] = []
  for (const line of lines) {
    const group = groupOf.get(line)
    if (!group) { items.push({ kind: 'entry', ...line }); continue }
    if (group[0] !== line) continue
    const held = new Set(group.flatMap(line => [line.entry, ...line.folded]))
    const entries = shown.filter(entry => held.has(entry))
    const key = `group:${entries[entries.length - 1]!.key}`
    items.push({ kind: 'group', key, entries, agents: group })
    if (expanded.has(key)) for (const member of group) items.push({ kind: 'entry', ...member, member: key })
  }
  return items
}
