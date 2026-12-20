import type { NotificationEntry } from '@/lib/notification-center'

/**
 * @@@bell-error-groups - agents that fail at about the same time are one line in the bell (shuxue 12-18, plan A): agent
 * errors within GROUP_WINDOW_MS of the newest of them fold into one run placed where its newest member is. In a run, one
 * agent is one line (shuxue 12-19): its newest error, with how many times it failed (`folded` holds the older ones). Two
 * or more agents make a group, counted in agents; one agent failing again and again is just its line. Anything else (a
 * wait, a card, a request) is never folded. Entries stay as they are in the centre: a group is only how the list draws
 * them. A group is named by its oldest member: errors come in bursts, and a newer one joining a group the person has open
 * must not close it under their eyes. (A newer error can still cut the older errors differently, since runs are cut from
 * the newest; that is not covered here.)
 */
export const GROUP_WINDOW_MS = 2 * 60_000

/** One agent's line: its newest entry, and its older errors of the same run, newest first. */
export type AgentLine = { entry: NotificationEntry; folded: NotificationEntry[] }

export type BellItem =
  | { kind: 'entry'; entry: NotificationEntry; folded?: NotificationEntry[]; member?: string }
  | { kind: 'group'; key: string; entries: NotificationEntry[]; agents: AgentLine[] }

const isAgentError = (entry: NotificationEntry) => entry.kind === 'agent' && entry.tone === 'error' && entry.at > 0
// An error that names no agent is its own line: errors are folded by who failed, never by what is missing.
const agentOf = ({ agent, key }: NotificationEntry) => agent?.userId ?? (agent ? `${agent.deviceId}/${agent.sessionId}` : key)

function agentLines(run: readonly NotificationEntry[]): AgentLine[] {
  const lines = new Map<string, AgentLine>()
  for (const entry of run) {
    const line = lines.get(agentOf(entry))
    if (line) line.folded.push(entry)
    else lines.set(agentOf(entry), { entry, folded: [] })
  }
  return [...lines.values()]
}

/**
 * What opening a line reads: a group's line reads the whole group; an agent's line, in a group or not, reads only that
 * agent's errors (juma4 12-19), so another agent's unread errors in the same group stay unread.
 */
export const readOnOpen = (item: BellItem): NotificationEntry[] =>
  item.kind === 'group' ? item.entries : [item.entry, ...(item.folded ?? [])]

/** `shown` is newest first; `expanded` holds the keys of the groups drawn open (their agents follow, marked `member`). */
export function bellItems(shown: readonly NotificationEntry[], expanded: ReadonlySet<string>): BellItem[] {
  const runOf = new Map<string, NotificationEntry[]>()
  let run: NotificationEntry[] = []
  const close = () => { if (run.length > 1) for (const entry of run) runOf.set(entry.key, run); run = [] }
  for (const entry of shown.filter(isAgentError)) {
    if (run.length && run[0]!.at - entry.at > GROUP_WINDOW_MS) close()
    run.push(entry)
  }
  close()
  const items: BellItem[] = []
  for (const entry of shown) {
    const group = runOf.get(entry.key)
    if (!group) { items.push({ kind: 'entry', entry }); continue }
    if (group[0] !== entry) continue
    const agents = agentLines(group)
    if (agents.length === 1) { items.push({ kind: 'entry', ...agents[0]! }); continue }
    const key = `group:${group[group.length - 1]!.key}`
    items.push({ kind: 'group', key, entries: group, agents })
    if (expanded.has(key)) for (const line of agents) items.push({ kind: 'entry', ...line, member: key })
  }
  return items
}
