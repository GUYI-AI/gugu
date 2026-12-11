// GUYI-AI/gugu#2548 — the desktop left sidebar as one list. Which conversations
// that list holds and where my own agents live, read only from data both trees already have. The shell's chat list
// (ChatListPanel) and the task page's left sidebar both import this file, so it holds no state.
import { useMemo, useSyncExternalStore } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import { deviceSessionsOf, useDirectoryDevices, useLiveDeviceSessions, type DeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { SIDEBAR_CONVERSATION_TYPES, SIDEBAR_MESSAGE_FILTERS, type SidebarFilter, type SidebarPinnedAgent } from './sidebarChatsBridge'
import type { OneListAgentRow } from '../innerSidebarBridge'
import type { SampleProjectContent } from '@/session/renderer/features/sample-project/content/types'
import { markdownPlainText } from '../markdownPlainText'
import { readArchivedGroups, subscribeArchivedGroups } from '../archivedGroupsRead'
import type { Identity, Profile } from '../displayIdentity'
import { useAuth } from '@/store/auth'
import { agentConversationOf, isArchivedOwnedAgent, isConversationOf } from '../agents/ownedAgentConversation'

/** Exclude archived personal DMs before either pinned or ordinary rows are chosen. History reads the original DMs separately. */
export function useLiveSidebarChats<T extends Pick<ChatItem, 'kind' | 'peer_user_id'>>(chats: readonly T[], identities: Readonly<Record<string, Identity>>, profiles: Readonly<Record<string, Profile>>) {
  const owner = useAuth().user?.id
  return useMemo(() => {
    const live = chats.filter(chat => chat.kind !== 'dm' || !isArchivedOwnedAgent(identities[chat.peer_user_id ?? ''], profiles[chat.peer_user_id ?? ''], owner))
    return live.length === chats.length ? chats : live
  }, [chats, identities, profiles, owner])
}

type ConversationType = (typeof SIDEBAR_CONVERSATION_TYPES)[number]

export function matchesSidebarFilters(
  filters: readonly SidebarFilter[],
  type: ConversationType | undefined,
  mentions: boolean,
  unread: boolean,
): boolean {
  const matchesType = !SIDEBAR_CONVERSATION_TYPES.some(option => filters.includes(option))
    || (type !== undefined && filters.includes(type))
  const matchesState = !SIDEBAR_MESSAGE_FILTERS.some(option => filters.includes(option))
    || (mentions && filters.includes('mentions'))
    || (unread && filters.includes('unread'))
  return matchesType && matchesState
}

/**
 * Where my agents live (#2599): where each was created, not the groups it is a member of. Membership is one agent to
 * many groups and changes as it joins and leaves, so it cannot say where one agent is; joining a group only makes it a
 * member there.
 */
/** 界面减法 #53: a row's avatar in the one list, in its 52px square (6px around it) on the rail and open alike. */
export const ONE_LIST_AVATAR_PX = 40

type AgentHomes = {
  /**
   * Agents created in a group the list holds (or one of its topics). A group that is gone (dissolved, left) is no home:
   * its agents get their own row. Every top-level task must have been created in one: a task created elsewhere is
   * reachable only from the agent's own row, so that agent keeps it.
   */
  readonly inGroups: ReadonlySet<string>
  /** Agents with a top-level task (no parent session). */
  readonly withTopLevelSession: ReadonlySet<string>
  /** Agents pinned to the sidebar (固定到左侧栏): a pinned session of theirs lives in a group. */
  readonly pinned: ReadonlySet<string>
  /** Agents whose every known session is a fork (has a parent session): a fork lives under its parent, never in the list. */
  readonly onlyForks: ReadonlySet<string>
}

/**
 * #2599 The agents that live in a group the list holds: each of their top-level tasks was born
 * (`AgentTaskHomes.bornIn`) in one of its groups, or in a topic of one (a topic is not a home of its own; it belongs to its
 * group). One task born nowhere, or in a group the list does not hold, keeps the agent's own row.
 */
function agentsInGroups(
  chats: readonly Pick<ChatItem, 'id' | 'kind' | 'source_chat_id'>[],
  bornIn: ReadonlyMap<string, ReadonlySet<string | null>>,
  gone: ReadonlySet<string>,
): Set<string> {
  const groups = new Set(chats.filter((chat) => chat.kind === 'group' && !gone.has(chat.id)).map((chat) => chat.id))
  const groupOf = new Map<string, string>()
  for (const chat of chats) if (chat.kind === 'topic' && chat.source_chat_id) groupOf.set(chat.id, chat.source_chat_id)
  const agents = new Set<string>()
  for (const [agentId, chatIds] of bornIn) {
    if ([...chatIds].every((chatId) => chatId !== null && groups.has(groupOf.get(chatId) ?? chatId))) agents.add(agentId)
  }
  return agents
}

/** A fork with a listed parent is nested. A fork whose parent is archived or unread keeps a row until its parent is listed. */
type AgentSessionHomes = Pick<AgentHomes, 'withTopLevelSession' | 'onlyForks'> & {
  /**
   * #2599 For each agent with a top-level task: the conversations those tasks were created from (null = one was created
   * from no conversation, or by a host that does not say).
   */
  readonly bornIn: ReadonlyMap<string, ReadonlySet<string | null>>
}

export function agentTaskHomes(machines: readonly Pick<DeviceSessions, 'sessions'>[]): AgentSessionHomes {
  const withTopLevelSession = new Set<string>()
  const listed = new Set(machines.flatMap(({ sessions }) => sessions.map((session) => session.conversationId)))
  const topLevel = new Set<string>()
  const forked = new Set<string>()
  const bornIn = new Map<string, Set<string | null>>()
  for (const { sessions } of machines) {
    for (const session of sessions) {
      const agentId = session.agent?.userId
      if (!agentId) continue
      if (session.parentConversationId && listed.has(session.parentConversationId)) {
        forked.add(agentId)
        continue
      }
      topLevel.add(agentId)
      withTopLevelSession.add(agentId)
      const chats = bornIn.get(agentId) ?? new Set<string | null>()
      chats.add(session.bornInChatId ?? null)
      bornIn.set(agentId, chats)
    }
  }
  return { withTopLevelSession, onlyForks: new Set([...forked].filter((agentId) => !topLevel.has(agentId))), bornIn }
}

/**
 * The one place an owned agent earns a row of its own: it lives in no group and it is not only a fork,
 * or the user pinned it to the sidebar (固定到左侧栏), which keeps its row although it lives elsewhere.
 */
function agentHasOwnRow(agentId: string, homes: AgentHomes): boolean {
  return homes.pinned.has(agentId) || (!homes.inGroups.has(agentId) && !homes.onlyForks.has(agentId))
}

/**
 * Does the one list show this conversation. It holds three kinds, in the list's own order (pinned first, then recent
 * activity): my standalone agents, groups, direct messages with people. Topics are never rows here.
 * `listed` = the list's existing rule for this conversation (isChatListed: an empty DM is not a conversation yet).
 * A standalone agent with a top-level task is shown before its DM has a message: that task is the conversation. So is
 * a pinned agent's pinned session (a top-level task too).
 */
export function oneListShows(
  chat: Pick<ChatItem, 'kind' | 'peer_user_id'>,
  listed: boolean,
  homes: AgentHomes,
): boolean {
  if (chat.kind === 'topic') return false
  const agent = agentConversationOf(chat.kind, chat.peer_user_id)
  if (!agent) return listed
  return agentHasOwnRow(agent, homes) && (listed || homes.withTopLevelSession.has(agent) || homes.pinned.has(agent))
}

/**
 * The task rows that stand for an agent's conversation while that conversation is not in the chat list yet: a pinned
 * agent's pinned session (the rows at the very top, in the order of `pins`: newest interaction first,
 * pinnedSidebarAgents), and a standalone task (the rows after every conversation, oneListTail). Once the agent's DM chat
 * is there, its chat row is the row. A task with no agent (`agentUserId` null) is always its own row.
 */
export function withoutAgentDm<P extends { readonly agentUserId: string | null }>(
  items: readonly P[],
  chats: Iterable<{ kind: string | null; peerUserId?: string | null }>,
): P[] {
  const rows = [...chats]
  return items.filter((item) => item.agentUserId === null || !rows.some((row) => isConversationOf(row.kind, row.peerUserId, item.agentUserId!)))
}

export function sidebarPinnedRows<C extends Pick<ChatItem, 'kind' | 'peer_user_id'>, P extends Pick<SidebarPinnedAgent, 'agentUserId'>>(
  chats: readonly C[],
  pins: readonly P[],
  matches: ((chat: C) => boolean) | null,
): { chat: C; pin: P }[] {
  const rows: { chat: C; pin: P }[] = []
  for (const pin of pins) {
    const chat = chats.find((candidate) => isConversationOf(candidate.kind, candidate.peer_user_id, pin.agentUserId) && (!matches || matches(candidate)))
    if (chat && !rows.some((row) => row.chat === chat)) rows.push({ chat, pin })
  }
  return rows
}

/**
 * #2574 My agents the one list draws as a row of their own, with what that row shows (its name before the 起名中 layer,
 * its face). `rows` = the rows the list draws (after oneListShows); a pinned agent's row (固定到左侧栏, `pinnedRows`) is
 * not one: it opens the group the agent lives in. The task page opens a standalone agent's inner column only
 * on these, so "has a row of its own" is decided here alone.
 */
export function oneListAgentRows(
  rows: readonly Pick<ChatItem, 'id' | 'kind' | 'peer_user_id' | 'name' | 'peer_alias' | 'alias'>[],
  pinnedRows: ReadonlyMap<string, unknown>,
  identities: Readonly<Record<string, { display_name?: string | null; avatar?: string | null; created_at?: string | null } | undefined>>,
): Map<string, OneListAgentRow> {
  const agents = new Map<string, OneListAgentRow>()
  for (const chat of rows) {
    const agent = agentConversationOf(chat.kind, chat.peer_user_id)
    if (!agent || pinnedRows.has(chat.id)) continue
    const identity = identities[agent]
    agents.set(agent, { chatId: chat.id, name: chatDisplayName(chat, identity?.display_name), avatar: identity?.avatar ?? null, createdAt: identity?.created_at ?? null })
  }
  return agents
}

/** Where my agents live, for every list of conversations (desktop sidebar, phone Messages and session sidebar, web). */
export function useAgentHomes(
  chats: readonly ChatItem[],
  pins: readonly Pick<SidebarPinnedAgent, 'agentUserId'>[],
): AgentHomes {
  const devices = useDirectoryDevices()
  const directory = useLiveDeviceSessions()
  // A group read as dissolved is gone before the chat list drops it (archivedGroupsRead): its agents get their own row.
  const archivedGroups = useSyncExternalStore(subscribeArchivedGroups, readArchivedGroups)
  const sessions = useMemo(
    () => agentTaskHomes(devices.map((device) => deviceSessionsOf(device, directory))),
    [devices, directory],
  )
  return useMemo(
    () => ({
      withTopLevelSession: sessions.withTopLevelSession,
      onlyForks: sessions.onlyForks,
      inGroups: agentsInGroups(chats, sessions.bornIn, archivedGroups),
      pinned: new Set(pins.map((pin) => pin.agentUserId)),
    }),
    [sessions, chats, archivedGroups, pins],
  )
}

/** #2569 This group has a row in the one list right now: the chat list draws it. Before the chat list has loaded, none is drawn. */
export function groupHasRow(chatId: string, listedGroups: ReadonlySet<string> | null): boolean {
  return listedGroups !== null && listedGroups.has(chatId)
}

/**
 * Rows of the one list that are not a conversation and never stand among the conversations: a top-level task whose
 * session has no 咕咕 identity (so no agent conversation stands for it), then the sample project.
 * They are drawn as conversation rows but come after every conversation row, in this order, whatever their times say:
 * the sample's times are written into it, so sorting by them would pin it to the top for everyone.
 */
type OneListTailRow =
  | { readonly kind: 'task'; readonly projectId: string; readonly sessionId: string }
  | { readonly kind: 'sample' }

/**
 * A standalone task whose conversation has not reached the chat list yet, newer than every row in it (a just-created
 * agent), is drawn where that conversation will land. The rest keep the tail. The landing place is inside the chat
 * list, which the shell draws, so these are handed to it (`publishSidebarFreshAgents`) and it places them among its own
 * rows (`sidebarFreshLines`); ❌ drawn from this side, above the list, where a pinned conversation would be above them.
 */
export function freshBeforeChatList<T extends { readonly time: number }>(
  sessionsWithoutChat: readonly T[],
  chats: Iterable<{ readonly activityAt: string | null }>,
): { fresh: T[]; rest: T[] } {
  let newest = 0
  for (const chat of chats) {
    const at = chat.activityAt ? Date.parse(chat.activityAt) : NaN
    if (Number.isFinite(at) && at > newest) newest = at
  }
  const fresh = sessionsWithoutChat.filter((session) => session.time > newest)
  return { fresh, rest: sessionsWithoutChat.filter((session) => !fresh.includes(session)) }
}

/**
 * gugu-dev#2304 where a just-created agent's row goes among the chat list's own rows: by time, as the agent's
 * conversation will be placed once it exists (`chatActivityAt`, the list's own sort key). Drawn there from the send,
 * the row stays put when that conversation takes its place — ❌ drawn at one end of the list and moving once.
 *
 * The rows that are not pinned only: the list keeps its pinned conversations first, and a task is not pinned until
 * someone pins it (then its own pinned row stands for it, `sidebarPinnedRows`).
 */
export function sidebarFreshLines<F extends { readonly time: number }, C>(
  fresh: readonly F[],
  chats: readonly C[],
  activityOf: (chat: C) => number,
): ({ readonly time: number } & ({ readonly fresh: F; readonly chat?: undefined } | { readonly fresh?: undefined; readonly chat: C }))[] {
  // The chats come in their own order; the sort is stable, so rows of the same time keep it.
  return [
    ...chats.map((chat) => ({ chat, time: activityOf(chat) })),
    ...fresh.map((row) => ({ fresh: row, time: row.time })),
  ].sort((left, right) => right.time - left.time)
}

export function oneListTail(
  sessionsWithoutChat: readonly { readonly projectId: string; readonly sessionId: string }[],
  sampleShown: boolean,
): OneListTailRow[] {
  return [
    ...sessionsWithoutChat.map(({ projectId, sessionId }) => ({ kind: 'task' as const, projectId, sessionId })),
    ...(sampleShown ? [{ kind: 'sample' as const }] : []),
  ]
}

/**
 * The sample project's row: its transcript's last message as a group row shows one, `<sender>: <text>`. The sender is
 * the sample's agent or the person looking at it (`ownerName`, the sample's other member); an Agent card is always theirs.
 */
export function sampleProjectLastLine(content: SampleProjectContent, ownerName: string): string {
  const last = content.messages.at(-1)
  if (!last) throw new Error('the sample project has no messages')
  const sender = last.kind !== 'task' && last.from === 'agent' ? content.agent.name : ownerName
  if (last.kind !== 'file') return `${sender}: ${markdownPlainText(last.text)}`
  const file = content.files.find((entry) => entry.id === last.file)
  if (!file) throw new Error(`the sample project's last message names a file it does not carry: ${last.file}`)
  return `${sender}: ${file.name}`
}
