import { readMemberRosterRevision, readRevisionResourceKey, type AccountRevisionEvent, type AccountRevisionListener } from '../lib/accountRevisionCoordinator'
import { agentFloodAdjustment } from '../lib/agentFloodAdjustments'
import { UI_EVENTS } from '../lib/uiEvents'
import { fileStorageUsage } from '../components/chat/fileStorageUsage'
import { fileHostOf } from '../lib/fileHost'
import { groupSettings } from '../components/chat/useGroupChatSettings'
import { groupRoster } from './useRoomCollab'
import { invalidateTopicsOn } from './useTopics'
import type { WindowVerification } from '../store/chatWindowVerification'

type SubscribeAccountRevision = (event: AccountRevisionEvent, listener: AccountRevisionListener) => () => void

const SETTLE_MS = 300
const ALL = '*'

/**
 * @@@room-invalidation — which room readings are invalid is decided by the account's revisions, ❌ by whether a room is
 * mounted. Each model here is read once and then only when a revision names its room (`fresh: Infinity`); `refresh`
 * reads at once where shown and marks the rest, read when they are next opened. The subscriptions are the account's,
 * so a room that was closed when its change arrived is still invalid when it is reopened — what the old read on every
 * open made up for. The revision cursor is persisted and replayed, so a change while the app was away arrives too.
 *
 * Rooms → events:
 * - roster: chat_members_changed, group_collab_changed (a topic's roster also follows its source line: refresh every
 *   topic roster, only shown ones read); a member added from this window (`groupCollabChanged`).
 * - settings: chat_meta_changed naming the room (every settings column, gugu-supabase 20261128153500; a group's also
 *   names its topics, whose inherited flood threshold follows the group's row), and this viewer's own membership, which
 *   carries its role (every room: a topic's authority follows its source line).
 * - topics: chat_changed naming a topic (`invalidateTopicsOn`).
 * - file storage usage: workspace_changed, message_file_changed (reservations also lapse by time: the model's poll).
 * - which machine keeps a chat file's current version (`fileHostOf`): workspace_changed naming the item.
 * - agent-flood ledger rows: a roster chat_members_changed (an undo is listen modes going back; `own` never is).
 * - a closed conversation's held overlays and read positions: reactions, receipts, read positions, who is in it
 *   (`WindowVerification`, @@@window-verified).
 * A burst (a group open's revisions, a local add) settles for SETTLE_MS into one read per room (#597). `own` member
 * revisions (a member's private fields) change no roster and no authority.
 */
export function invalidateRoomsOn(userId: string, subscribeAccountRevision: SubscribeAccountRevision, windows: WindowVerification,
  topicsOf: (chatId: string) => readonly string[]): () => void {
  const pending = { rosters: new Set<string>(), settings: new Set<string>(), storage: new Set<string>() }
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    timer = undefined
    const { rosters, settings, storage } = pending
    for (const chatId of rosters) void groupRoster.refresh(chatId)
    if (rosters.size) void groupRoster.refresh(undefined, 'topic')
    if (settings.has(ALL)) void groupSettings.refresh()
    else for (const chatId of settings) void groupSettings.refresh(chatId)
    for (const chatId of storage) void fileStorageUsage.refresh(chatId)
    for (const set of [rosters, settings, storage]) set.clear()
  }
  const later = (into: Set<string>, chatIds: Iterable<string>) => {
    for (const chatId of chatIds) into.add(chatId)
    timer ??= setTimeout(flush, SETTLE_MS)
  }
  const chatIdsOf = (event: AccountRevisionEvent, operations: readonly { payload: unknown }[]) =>
    operations.map((operation) => readRevisionResourceKey(operation.payload, event).chatId)
  const onLocalCollab = (event: Event) => {
    const chatId = (event as CustomEvent<{ chatId?: string }>).detail?.chatId
    if (chatId) later(pending.rosters, [chatId])
  }
  window.addEventListener(UI_EVENTS.groupCollabChanged, onLocalCollab)
  const stops = [
    subscribeAccountRevision('chat_members_changed', (operations) => {
      const roster = operations.map((operation) => readMemberRosterRevision(operation.payload)).filter((revision) => !revision.own)
      if (!roster.length) return
      later(pending.rosters, roster.map((revision) => revision.chatId))
      if (roster.some((revision) => revision.memberId === userId)) later(pending.settings, [ALL])
      void agentFloodAdjustment.refresh()
    }),
    subscribeAccountRevision('group_collab_changed', (operations) => later(pending.rosters, chatIdsOf('group_collab_changed', operations))),
    subscribeAccountRevision('chat_meta_changed', (operations) =>
      later(pending.settings, chatIdsOf('chat_meta_changed', operations).flatMap((chatId) => [chatId, ...topicsOf(chatId)]))),
    subscribeAccountRevision('workspace_changed', (operations) => {
      later(pending.storage, chatIdsOf('workspace_changed', operations))
      for (const operation of operations) {
        const itemId = readRevisionResourceKey(operation.payload, 'workspace_changed').entityId
        if (itemId) void fileHostOf.refresh(itemId)
      }
    }),
    subscribeAccountRevision('message_file_changed', (operations) => later(pending.storage, chatIdsOf('message_file_changed', operations))),
    invalidateTopicsOn(userId, subscribeAccountRevision),
    windows.watch(userId, subscribeAccountRevision),
  ]
  return () => {
    clearTimeout(timer)
    window.removeEventListener(UI_EVENTS.groupCollabChanged, onLocalCollab)
    for (const stop of stops) stop()
  }
}
