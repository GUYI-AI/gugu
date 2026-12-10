import { useCallback, useMemo, useRef, type MutableRefObject } from 'react'
import { chatHasUnread, mergeFetchedChatsPreservingActiveLocal } from '@gugu/core/shared/ui/chatModels'
import { createChatNotificationPayload, shouldNotify, type MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { ChatListWriter } from './chatListState'
import { publishChatSnapshot, readDurableList } from '../lib/chatSnapshotPublication'
import { subscribePrivateTopic, unsubscribePrivateTopic, type PrivateTopicHandle } from '../lib/realtimeChannel'
import { platform } from '../platform'
import { i18n } from '@/i18n'
import { sendGroupPreview } from '@/lib/sendGroupPreview'
import { isChatOnScreen } from '../lib/onScreenChat'
import { parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import { chatPreviewText } from '../lib/systemNoticeText'
import { imSelectors, type AccountImRepository, type IdentityPublication, type RosterPublication } from '../lib/imRepository'
import { prepareProjectedReadWatermark } from './chatRealtimeMutations'
import { currentAuthSessionSignal } from '../lib/authSessionLoss'
import { publishChatRemovalFacts } from '../lib/chatRemovalBridge'
import {
  createChatProjection, readProjectionCursor,
  type ChatProjection, type ChatProjectionAttachment,
} from '../lib/chatProjection'
import { shareRows } from '../lib/chatProjectionAlgebra'
import type { LineEvent } from '../lib/listChannels'
import { presentChatMessage } from '../lib/chatNotificationPresentation'
import { unknownMemberName } from '../lib/memberFallbackName'
import { rendererLogger } from '@/lib/log'

// @@@selection-is-intent (#4314) — 一次刷新没提到某条会话，含义取决于这一发相对「最后一次看见它」有多新：
// 刚 open_dm 出来的会话还没被任何一发投影过，对它的沉默是仪器还没读到、不是阴性读数。契约见 [[conversation-data]]。
export type ChatListProjectionLedger = ReturnType<typeof createChatListProjectionLedger>

export function createChatListProjectionLedger() {
  const lastSeenSeq = new Map<string, number>()
  const optimistic = new Map<string, ChatItem>()
  return {
    /** 冷启动播种：durable snapshot 是上一次会话的服务端投影。 */
    seedFromCache(chats: readonly ChatItem[]) { for (const c of chats) if (!lastSeenSeq.has(c.id)) lastSeenSeq.set(c.id, 0) },
    recordProjected(chats: readonly ChatItem[], requestSeq: number) {
      for (const c of chats) if ((lastSeenSeq.get(c.id) ?? 0) < requestSeq) lastSeenSeq.set(c.id, requestSeq)
    },
    /** 撤销要三条同时成立：调用方显式放弃保留、这一发没看见它、且这份沉默比最后一次看见它更新。 */
    shouldRevokeActive({ activeChatId, fetched, requestSeq, preserveMissingActive }: {
      activeChatId: string | null; fetched: readonly ChatItem[]; requestSeq: number; preserveMissingActive?: boolean
    }) {
      if (!activeChatId || preserveMissingActive !== false) return false
      if (fetched.some((c) => c.id === activeChatId)) return false
      const seenSeq = lastSeenSeq.get(activeChatId)
      return seenSeq !== undefined && seenSeq < requestSeq
    },
    /** 调用方确知已存在、服务端还没投影出来的行：每次列表落地补回去，被投影出来那一刻自己出列。 */
    rememberOptimistic(chat: ChatItem) { optimistic.set(chat.id, chat) },
    /** 权威地离场(删会话/退群/确证失去访问权):乐观行与「最后一次看见它」的水位一起丢弃 —— 之后它若以同一 id 回来,对它的沉默不再有资格撤销 (#4314)。 */
    forgetChat(chatId: string) { optimistic.delete(chatId); lastSeenSeq.delete(chatId) },
    forgetDeleted(isDeleted: (id: string) => boolean) {
      for (const id of new Set([...lastSeenSeq.keys(), ...optimistic.keys()])) {
        if (isDeleted(id)) { optimistic.delete(id); lastSeenSeq.delete(id) }
      }
    },
    retireProjected(chatIds: Iterable<string>) { for (const id of chatIds) optimistic.delete(id) },
    missingFrom: (merged: readonly ChatItem[]) => [...optimistic.values()].filter((r) => !merged.some((c) => c.id === r.id)),
  }
}

// 落地一份服务端列表并返回该进内存列表的那一份。#3661 不变量:本地保留 / 乐观补回的行不进 durable snapshot。
async function applyFetchedChatList(
  ledger: ChatListProjectionLedger,
  repository: AccountImRepository,
  snapshot: { fetched: readonly ChatItem[]; identities: IdentityPublication; rosters?: RosterPublication },
  into: { currentChats: readonly ChatItem[]; activeChatId: string | null; revokeMissingActive: boolean; isConversationDeleted?: (id: string) => boolean; liveChats?: () => readonly ChatItem[] },
): Promise<ChatItem[]> {
  const { identities } = snapshot
  const { currentChats, activeChatId, revokeMissingActive, isConversationDeleted } = into
  const fetched = snapshot.fetched.filter(chat => !isConversationDeleted?.(chat.id))
  if (isConversationDeleted) ledger.forgetDeleted(isConversationDeleted)
  const ids = new Set(fetched.map((chat) => chat.id))
  ledger.retireProjected(ids)
  if (revokeMissingActive && activeChatId) ledger.forgetChat(activeChatId)
  const merged = mergeFetchedChatsPreservingActiveLocal([...fetched], currentChats.filter(chat => !isConversationDeleted?.(chat.id)), activeChatId,
    { preserveMissingActive: !revokeMissingActive })
  // Select from the same live owner inside the repository transaction. A delayed
  // snapshot must not persist an optimistic tuple that was already rolled back.
  await publishChatSnapshot(repository, () => {
    const live = into.liveChats?.() ?? currentChats
    const published = shareRows(live, mergeFetchedChatsPreservingActiveLocal([...fetched], live, activeChatId,
      { preserveMissingActive: !revokeMissingActive }).filter(chat => ids.has(chat.id)))
    return published
  }, identities, isConversationDeleted, snapshot.rosters)
  if (isConversationDeleted) ledger.forgetDeleted(isConversationDeleted)
  const visible = merged.filter(chat => !isConversationDeleted?.(chat.id))
  const missing = ledger.missingFrom(visible)
  // 结构共享:没变的会话行沿用内存里那一版对象。投影每批都重拼全部行,不共享的话一条新消息
  // 就让当前会话 activeChat 换身份,聊天面板里以它为依赖的派生全部重算、每条气泡的 memo 随之失效。
  return shareRows(currentChats, missing.length > 0 ? [...missing, ...visible] : visible)
}

const log = rendererLogger('chat-notification')
/** #3416 How long a banner waits for its pictures before going out without them (they are then refreshed, silently). */
const PRESENTATION_BUDGET_MS = 1200

/** A message my list's channels announced (@@@message-arrivals, once: @@@announced-mark), with its list row already published. */
export async function notifyForArrival(
  accountId: string,
  chat: ChatItem,
  message: MessageArrival,
  context: { onScreen: (chatId: string) => boolean; notificationsEnabled: boolean; soundEnabled: boolean; isCurrent?: () => boolean; peerName?: string | null },
): Promise<void> {
  if (!platform.capabilities.notifications) return
  if (!shouldNotify({ kind: 'message', accountId, chat, message },
    { enabled: context.notificationsEnabled, onScreen: context.onScreen(chat.id) })) return
  const payload = { ...createChatNotificationPayload({ ...chat,
    last_message_preview: (sendGroupPreview(message.send_group_size) ?? chatPreviewText({ last_message_preview: message.preview, last_message_notice: parseSystemNotice(message) }))
      || i18n.t('chatList.newMessage', { ns: 'messaging' }) }, i18n.t('brand.name', { ns: 'main' }), context.peerName), silent: !context.soundEnabled }
  // #3416 A host that draws conversations is told whose message this is (the other person's / the group's face, the real
  // author); the rest of the hosts get the notification exactly as before. Identity and faces stay on this device.
  const presented = platform.capabilities.conversationNotifications
    ? await import('../lib/chatNotificationFaces')
      .then(({ createNotificationFaceSources }) =>
        presentChatMessage({ accountId, chat, message, title: payload.title, unknownAuthorName: unknownMemberName() },
          createNotificationFaceSources(), PRESENTATION_BUDGET_MS))
      // The banner is what matters: without its pictures it still goes out as before.
      .catch((error: unknown) => { log.error({ error: error instanceof Error ? error.name : 'unknown' }, 'chat notification presentation failed'); return null })
    : null
  await platform.showNotification(presented ? { ...payload, presentation: presented.presentation } : payload)
  // Late pictures refresh the banner that is still up: same message, no new alert, never for another account.
  void presented?.refresh?.then((presentation) => {
    if (context.isCurrent?.() !== false) return platform.showNotification({ ...payload, presentation })
  }).catch((error: unknown) => log.error({ error: error instanceof Error ? error.name : 'unknown' }, 'chat notification picture refresh failed'))
}

/** 屏上正打开的主时间线不产生未读红点；别的话题流仍保留。 */
function acknowledgeOnScreenChatRows(
  rows: readonly ChatItem[],
  context: {
    current?: readonly ChatItem[]
    onScreen: (chatId: string) => boolean
    canAcknowledge?: (chatId: string) => boolean
    /** 屏幕上真正可见的最大 seq(已落地的窗口消息);确认不得越过它。 */
    visibleSeqOf?: (chatId: string) => number
    /** 延迟写入真正执行时用它读**当前**的行:决策与执行之间隔着 await(评审)。 */
    liveRows?: () => readonly ChatItem[]
    deferPersist?: (persist: () => void) => void
  },
): ChatItem[] {
  const currentById = new Map(context.current?.map((chat) => [chat.id, chat]) ?? [])
  return rows.map((chat) => {
    if (!context.onScreen(chat.id) || context.canAcknowledge?.(chat.id) === false) return chat
    const current = currentById.get(chat.id)
    // Choose the whole read tuple before raising its version. Combining an old count/locator
    // with a new optimistic version would defeat the merge's stale-response protection.
    const [basis] = mergeFetchedChatsPreservingActiveLocal([chat], current ? [current] : [], chat.id,
      { preserveMissingActive: false })
    if (!chatHasUnread(basis)) return basis
    const visible = context.visibleSeqOf ? context.visibleSeqOf(chat.id) : Number.POSITIVE_INFINITY
    const seq = Math.min(Math.max(basis.last_read_seq, basis.next_message_seq - 1), visible)
    if (seq <= basis.last_read_seq) return basis
    const prepared = prepareProjectedReadWatermark(basis, seq)
    const persist = () => {
      // 决策到这里中间隔着 await(评审):读状态若已往前走,这条确认作废 —— 本地不写,RPC 也不发。
      const latest = context.liveRows?.().find((row) => row.id === chat.id)
      if ((latest?.read_state_version ?? 0) > (basis.read_state_version ?? 0)) return
      prepared.persist()
    }
    if (context.deferPersist) context.deferPersist(persist)
    else persist()
    return prepared.chat
  })
}

// @@@chat-projection — store 这一侧怎么消费投影:属主按账号一个、权威行落地、接到 revision 派发上。
// 投影自己的代数与取数在 lib/chatProjection*.ts(唯一属主,spec I7);这里只有 store 那一半,
// 与上面 applyFetchedChatList 同域 —— 落地用的就是它。**快照与增量共用这一条**,❌ 不写第二套。
export function useChatProjectionBinding(deps: {
  ledger: ChatListProjectionLedger
  repositoryRef: MutableRefObject<AccountImRepository | null>
  getRepository: () => Promise<AccountImRepository>
  chatsRef: { readonly current: ChatItem[] }
  activeChatIdRef: MutableRefObject<string | null>
  requestSeqRef: MutableRefObject<number>
  notifications: { chatMessages: boolean; sound: boolean }
  canAcknowledge: (chatId: string) => boolean
  /** 屏幕上真正可见的最大 seq(已落地的窗口消息);确认不得越过它。 */
  visibleSeqOf: (chatId: string) => number
  list: ChatListWriter
  setChatsLoad: (state: 'idle') => void
  /** 当前选中被权威地撤销了 —— store 自己决定怎么清空那一侧的状态。 */
  onActiveRevoked: (chatId: string) => void
}) {
  const { ledger, repositoryRef, getRepository, chatsRef, activeChatIdRef, requestSeqRef, list, setChatsLoad, onActiveRevoked, canAcknowledge, visibleSeqOf } = deps
  const ownerRef = useRef<{ accountId: string; owner: ChatProjection } | null>(null)

  const ownerFor = useCallback((accountId: string): ChatProjection => {
    if (ownerRef.current?.accountId !== accountId) {
      ownerRef.current?.owner.reset() // 换账号即换属主(store 不跨账号留存)
      ownerRef.current = { accountId, owner: createChatProjection(accountId, {
        rows: () => chatsRef.current,
        identity: (id) => repositoryRef.current?.accountId === accountId ? imSelectors.identitiesById(repositoryRef.current.snapshot())[id] : undefined,
        profiles: () => repositoryRef.current?.accountId === accountId ? imSelectors.profilesById(repositoryRef.current.snapshot()) : {},
        durable: () => repositoryRef.current?.accountId === accountId ? readDurableList(repositoryRef.current) : null,
      }) }
    }
    return ownerRef.current.owner
  }, [chatsRef, repositoryRef])

  /** `revokedMembership` 是增量那一路的另一半判据:要**权威的成员行 tombstone**,不是整表缺席(#4314)。 */
  const publish = useCallback(async function publishSnapshot(
    fetched: readonly ChatItem[],
    identities: IdentityPublication,
    options: { requestSeq: number; notify: boolean; preserveMissingActive?: boolean; revokedMembership?: (chatId: string) => boolean },
  ): Promise<void> {
    const whole = ownerRef.current?.owner.holdsWhole() === true // as of `fetched`, before any wait
    const repository = await getRepository()
    const accountId = repository.accountId
    const isCurrent = () => repositoryRef.current?.accountId === accountId
    if (!isCurrent()) return
    const activeChatId = activeChatIdRef.current
    const isConversationDeleted = ownerRef.current?.accountId === accountId
      ? ownerRef.current.owner.isConversationDeleted : undefined
    const canRevokeMembership = (chatId: string | null) => !options.revokedMembership || options.revokedMembership(chatId!)
    const isDeleted = (chatId: string | null) => !!chatId && isConversationDeleted?.(chatId) === true
    const missing = (chatId: string | null) => ledger.shouldRevokeActive({
      activeChatId: chatId, fetched, requestSeq: options.requestSeq, preserveMissingActive: options.preserveMissingActive,
    })
    const revokeMissingActive = isDeleted(activeChatId) || missing(activeChatId) && canRevokeMembership(activeChatId)
    ledger.recordProjected(fetched, options.requestSeq)
    const rosters = ownerRef.current?.accountId === accountId ? ownerRef.current.owner.rosters : undefined
    const published = await applyFetchedChatList(ledger, repository, { fetched, identities, rosters },
      { currentChats: chatsRef.current, activeChatId, revokeMissingActive, isConversationDeleted,
        liveChats: () => repositoryRef.current?.accountId === accountId ? chatsRef.current : [] })
    if (!isCurrent()) return
    // Rebase on service rows and live state so a rollback during the write survives publication.
    const current = chatsRef.current
    const serviceById = new Map(fetched.map(row => [row.id, row]))
    const currentById = new Map(current.map(row => [row.id, row]))
    const rebased = published.flatMap(row => {
      if (isConversationDeleted?.(row.id)) return []
      const source = serviceById.get(row.id) ?? currentById.get(row.id)
      return source ? [source] : []
    })
    // Recheck the live selection and keep the initial revocation if the apply already retired its ledger entry.
    const selectedChatId = activeChatIdRef.current
    const revokeCurrent = () => !!selectedChatId && (isDeleted(selectedChatId)
      || ((selectedChatId === activeChatId && revokeMissingActive) || missing(selectedChatId)) && canRevokeMembership(selectedChatId))
    const revokeSelected = revokeCurrent()
    const merged = mergeFetchedChatsPreservingActiveLocal(rebased, current, selectedChatId,
      { preserveMissingActive: !revokeSelected })
    const pendingReads: Array<() => void> = []
    const acknowledged = acknowledgeOnScreenChatRows(merged, {
      current, onScreen: isChatOnScreen, canAcknowledge, visibleSeqOf,
      deferPersist: (persist) => pendingReads.push(persist),
    })
    // An on-screen read this publication made is mine alone until the server has it: stored as a patch is.
    list.accept(accountId, shareRows(current, acknowledged), acknowledged.filter((row, index) => row !== merged[index]))
    // @@@list-read — the list is read once a whole list is published, whoever read it (a caller's failed read is not the last word).
    if (whole) setChatsLoad('idle')
    const removalFacts = () => {
      const binding = ownerRef.current
      if (binding?.accountId === accountId) publishChatRemovalFacts(accountId, id =>
        ownerRef.current === binding && repositoryRef.current?.accountId === accountId
        && (binding.owner.isConversationDeleted(id) || binding.owner.isMembershipRevoked(id) || binding.owner.isConversationArchived(id)), async ids => {
          if (ownerRef.current !== binding || repositoryRef.current?.accountId !== accountId) return
          const rows = await binding.owner.readRestoredLayoutMemberships(ids, readProjectionCursor(repositoryRef.current), currentAuthSessionSignal())
          if (rows !== null && ownerRef.current === binding && isCurrent()) {
            await publishSnapshot(rows, binding.owner.identities, { requestSeq: ++requestSeqRef.current, notify: false,
              preserveMissingActive: false, revokedMembership: binding.owner.isMembershipRevoked })
          }
        })
    }
    removalFacts()
    for (const persist of pendingReads) persist()
    if (revokeMissingActive && activeChatId && activeChatId !== selectedChatId) onActiveRevoked(activeChatId)
    if (revokeSelected && selectedChatId) onActiveRevoked(selectedChatId)
  }, [ledger, activeChatIdRef, canAcknowledge, visibleSeqOf, chatsRef, getRepository, onActiveRevoked, list, repositoryRef, requestSeqRef, setChatsLoad])

  /** 冷启快照:一次整表读 + 缺的人走与增量同一套族读 ⇒ ≤2 波(spec I7,没有第二条拉取路)。 */
  const hydrate = useCallback((accountId: string) => ownerFor(accountId)
    .hydrate(readProjectionCursor(repositoryRef.current), currentAuthSessionSignal()), [ownerFor, repositoryRef])

  /** The whole list read again (@@@whole-list), published like any batch; the account revision it is as of. */
  const readWhole = useCallback(async (accountId: string, signal: AbortSignal, again: boolean) => {
    const binding = ownerRef.current
    if (!binding || binding.accountId !== accountId) throw new Error('Conversation projection is not attached')
    const whole = await binding.owner.readWhole(readProjectionCursor(repositoryRef.current), signal, again)
    if (ownerRef.current !== binding) throw new Error('Conversation projection was replaced during the whole list read')
    await publish(whole.rows, binding.owner.identities, { requestSeq: ++requestSeqRef.current, notify: false,
      preserveMissingActive: false, revokedMembership: binding.owner.isMembershipRevoked })
    return { revision: whole.revision, chatIds: whole.rows.map(row => row.id) }
  }, [publish, repositoryRef, requestSeqRef])

  const hasDeletedConversation = useCallback((accountId: string, chats: readonly ChatItem[]) =>
    chats.some(chat => ownerFor(accountId).isConversationDeleted(chat.id)), [ownerFor])

  // Capture this account's owner now; a queued commit must never re-enter ownerFor after an account switch.
  const identityPublication = useCallback((accountId: string) => ownerFor(accountId).identities, [ownerFor])

  /** A conversation named before the list holds it (a topic I just made, a link to one I just joined): read its row,
   * the same my_list re-read a channel `row` event makes. */
  const readRows = useCallback(async (accountId: string, chatIds: readonly string[]) => {
    const binding = ownerRef.current
    if (!binding || binding.accountId !== accountId) throw new Error('Conversation projection is not attached')
    // Covered (null): a read already in flight settled these rows (the channel's own `row` for a topic I just made);
    // its publication may not have landed yet, so publish what the projection holds now.
    const rows = await binding.owner.applyChannel([{ kind: 'reread', chat_ids: chatIds }], readProjectionCursor(repositoryRef.current), currentAuthSessionSignal())
      ?? binding.owner.current()
    if (ownerRef.current !== binding) return
    await publish(rows, binding.owner.identities, { requestSeq: ++requestSeqRef.current, notify: false, preserveMissingActive: true })
  }, [publish, repositoryRef, requestSeqRef])

  /**
   * A conversation my own call took out of my list (archive: my seat kept; leave: my seat gone): the call answers my seat's
   * list version, and its `list` event is applied now as of it, so a read still in flight does not bring the row back
   * (@@@list-v). `live` false once the answer is in (the account was switched): nothing is applied, and false is returned.
   */
  const leftList = useCallback(async (accountId: string | null, chatId: string, seat: 'kept' | 'gone', answer: Promise<string | null>, live: () => boolean = () => true) => {
    const listV = await answer
    if (listV === null) throw new Error(`${chatId}: my own archive or leave answered no list version`)
    if (!live()) return false
    if (!accountId) return true
    const event: Extract<LineEvent, { kind: 'gone' }> = { kind: 'gone', chat_id: chatId, archived: seat === 'kept', seat, list_v: listV }
    const binding = ownerRef.current
    if (!binding || binding.accountId !== accountId) throw new Error('Conversation projection is not attached')
    const rows = await binding.owner.applyChannel([event], readProjectionCursor(repositoryRef.current), currentAuthSessionSignal())
    if (rows === null || ownerRef.current !== binding) return true
    await publish(rows, binding.owner.identities, { requestSeq: ++requestSeqRef.current, notify: false, preserveMissingActive: false,
      revokedMembership: binding.owner.isMembershipRevoked })
    return true
  }, [publish, repositoryRef, requestSeqRef])

  const attach = useCallback((accountId: string, subscribe: ChatProjectionAttachment['subscribe']) => {
    const owner = ownerFor(accountId)
    return owner.attach({
      subscribe,
      cursor: () => readProjectionCursor(repositoryRef.current),
      signal: currentAuthSessionSignal,
      publish: (rows) => publish(rows, owner.identities, {
        requestSeq: ++requestSeqRef.current, notify: true,
        preserveMissingActive: false, revokedMembership: owner.isMembershipRevoked,
      }),
      topics: { subscribe: subscribePrivateTopic, unsubscribe: handle => unsubscribePrivateTopic(handle as PrivateTopicHandle) },
    })
  }, [ownerFor, publish, repositoryRef, requestSeqRef])

  // Keep subscriptions stable across renders (#4314).
  return useMemo(() => ({ hydrate, identityPublication, publish, attach, hasDeletedConversation, readRows, readWhole, leftList }), [hydrate, identityPublication, publish, attach, hasDeletedConversation, readRows, readWhole, leftList])
}
