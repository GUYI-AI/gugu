import { useCallback, useMemo, useRef, type MutableRefObject } from 'react'
import { chatHasUnread, mergeFetchedChatsPreservingActiveLocal } from '@gugu/core/shared/ui/chatModels'
import { createChatNotificationPayload, shouldNotify, type MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { publishChatSnapshot, readDurableList } from '../lib/chatSnapshotPublication'
import { renewListListener } from '../lib/personalListBackend'
import { subscribePrivateTopic, unsubscribePrivateTopic, type PrivateTopicHandle } from '../lib/realtimeChannel'
import { platform } from '../platform'
import { i18n } from '@/i18n'
import { sendGroupPreview } from '@/lib/sendGroupPreview'
import { isChatOnScreen } from '../lib/onScreenChat'
import { parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import { chatPreviewText } from '../lib/systemNoticeText'
import { imSelectors, type AccountImRepository, type IdentityPublication } from '../lib/imRepository'
import type { PersonalConversationDeletion } from '../lib/deleteListedConversation'
import type { PersonalConversationStateReceipt } from '../lib/hideListedConversation'
import { prepareProjectedReadWatermark } from './chatRealtimeMutations'
import { currentAuthSessionSignal } from '../lib/authSessionLoss'
import { publishChatRemovalFacts, publishChatRemoved } from '../lib/chatRemovalBridge'
import {
  createChatProjection, readProjectionCursor,
  type ChatProjection, type ChatProjectionAttachment,
} from '../lib/chatProjection'
import { compareStamp, shareRows } from '../lib/chatProjectionAlgebra'
import { presentChatMessage } from '../lib/chatNotificationPresentation'
import { unknownMemberName } from '../lib/memberFallbackName'
import { rendererLogger } from '@/lib/log'
import type { ChatWindowCache } from './chatWindowCache'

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
  snapshot: { fetched: readonly ChatItem[]; identities: IdentityPublication },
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
  }, identities, isConversationDeleted)
  if (isConversationDeleted) ledger.forgetDeleted(isConversationDeleted)
  const visible = merged.filter(chat => !isConversationDeleted?.(chat.id))
  const missing = ledger.missingFrom(visible)
  // 结构共享:没变的会话行沿用内存里那一版对象。投影每批都重拼全部行,不共享的话一条新消息
  // 就让当前会话 activeChat 换身份,聊天面板里以它为依赖的派生全部重算、每条气泡的 memo 随之失效。
  return shareRows(currentChats, missing.length > 0 ? [...missing, ...visible] : visible)
}

const log = rendererLogger('chat-notification')
const notifiedSends = new Set<string>()
/** #3416 How long a banner waits for its pictures before going out without them (they are then refreshed, silently). */
const PRESENTATION_BUDGET_MS = 1200

/** A message my list's channels announced (@@@message-arrivals), with its list row already published. */
export async function notifyForArrival(
  accountId: string,
  chat: ChatItem,
  message: MessageArrival,
  context: { onScreen: (chatId: string) => boolean; notificationsEnabled: boolean; soundEnabled: boolean; isCurrent?: () => boolean; peerName?: string | null },
): Promise<void> {
  if (!platform.capabilities.notifications) return
  if (!shouldNotify({ kind: 'message', accountId, chat, message },
    { enabled: context.notificationsEnabled, onScreen: context.onScreen(chat.id) })) return
  // A retried broadcast or the other transport during a rollout identifies the
  // same send. Mark it before awaiting presentation so concurrent copies agree.
  const sendKey = JSON.stringify([accountId, chat.id, message.send_group_id ?? message.id])
  if (notifiedSends.has(sendKey)) return
  notifiedSends.add(sendKey)
  if (notifiedSends.size > 4096) notifiedSends.delete(notifiedSends.values().next().value!)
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

interface OnScreenAcknowledgementContext {
  current?: readonly ChatItem[]
  onScreen: (chatId: string) => boolean
  canAcknowledge?: (chatId: string) => boolean
  /** 屏幕上真正可见的最大 seq(已落地的窗口消息);确认不得越过它。 */
  visibleSeqOf?: (chatId: string) => number
  /** 延迟写入真正执行时用它读**当前**的行:决策与执行之间隔着 await(评审)。 */
  liveRows?: () => readonly ChatItem[]
  deferPersist?: (persist: () => void) => void
}

/** 屏上正打开的主时间线不产生未读红点；别的话题流仍保留。 */
function acknowledgeOnScreenChatRows(rows: readonly ChatItem[], context: OnScreenAcknowledgementContext): ChatItem[] {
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
    persistOnScreenRead(context, chat, basis, prepared)
    return prepared.chat
  })
}

function persistOnScreenRead(
  context: OnScreenAcknowledgementContext, chat: ChatItem, basis: ChatItem,
  prepared: ReturnType<typeof prepareProjectedReadWatermark>,
): void {
  const persist = () => {
    // 决策到这里中间隔着 await(评审):读状态若已往前走,这条确认作废 —— 本地不写,RPC 也不发。
    const latest = context.liveRows?.().find((row) => row.id === chat.id)
    if ((latest?.read_state_version ?? 0) > (basis.read_state_version ?? 0)) return
    prepared.persist()
  }
  if (context.deferPersist) context.deferPersist(persist)
  else persist()
}

// @@@chat-projection — store 这一侧怎么消费投影:属主按账号一个、权威行落地、接到 revision 派发上。
// 投影自己的代数与取数在 lib/chatProjection*.ts(唯一属主,spec I7);这里只有 store 那一半,
// 与上面 applyFetchedChatList 同域 —— 落地用的就是它。**快照与增量共用这一条**,❌ 不写第二套。
interface ChatProjectionBindingDeps {
  ledger: ChatListProjectionLedger
  repositoryRef: MutableRefObject<AccountImRepository | null>
  getRepository: () => Promise<AccountImRepository>
  chatsRef: MutableRefObject<ChatItem[]>
  activeChatIdRef: MutableRefObject<string | null>
  requestSeqRef: MutableRefObject<number>
  notifications: { chatMessages: boolean; sound: boolean }
  canAcknowledge: (chatId: string) => boolean
  /** 屏幕上真正可见的最大 seq(已落地的窗口消息);确认不得越过它。 */
  visibleSeqOf: (chatId: string) => number
  setChats: (rows: ChatItem[]) => void
  /** 当前选中被权威地撤销了 —— store 自己决定怎么清空那一侧的状态。 */
  onActiveRevoked: (chatId: string) => void
  /** Conversations opened later start from the member read positions this projection already holds. */
  conversations: Pick<ChatWindowCache, 'readSeqsOf'>
}

type ChatProjectionOwner = { accountId: string; owner: ChatProjection }

interface ChatProjectionPublishOptions {
  requestSeq: number
  notify: boolean
  preserveMissingActive?: boolean
  revokedMembership?: (chatId: string) => boolean
}

type ChatProjectionPublish = (fetched: readonly ChatItem[], identities: IdentityPublication, options: ChatProjectionPublishOptions) => Promise<void>

interface ChatProjectionPublishContext extends Pick<ChatProjectionBindingDeps,
  'ledger' | 'repositoryRef' | 'getRepository' | 'chatsRef' | 'activeChatIdRef' | 'requestSeqRef'
  | 'canAcknowledge' | 'visibleSeqOf' | 'onActiveRevoked'> {
  ownerRef: MutableRefObject<ChatProjectionOwner | null>
  acceptRows: (accountId: string, rows: ChatItem[]) => void
}

async function publishProjectionSnapshot(
  context: ChatProjectionPublishContext,
  fetched: readonly ChatItem[],
  identities: IdentityPublication,
  options: ChatProjectionPublishOptions,
  publishSnapshot: ChatProjectionPublish,
): Promise<void> {
  const { ledger, repositoryRef, getRepository, chatsRef, activeChatIdRef, canAcknowledge, visibleSeqOf,
    ownerRef, acceptRows, onActiveRevoked } = context
  const repository = await getRepository()
  const accountId = repository.accountId
  if (repositoryRef.current?.accountId !== accountId) return
  const activeChatId = activeChatIdRef.current
  const isConversationDeleted = ownerRef.current?.accountId === accountId
    ? ownerRef.current.owner.isConversationDeleted : undefined
  const revokeMissingActive = shouldRevokeInitialSelection(ledger, activeChatId, fetched, options, isConversationDeleted)
  ledger.recordProjected(fetched, options.requestSeq)
  const published = await applyFetchedChatList(ledger, repository, { fetched, identities },
    { currentChats: chatsRef.current, activeChatId, revokeMissingActive, isConversationDeleted,
      liveChats: () => repositoryRef.current?.accountId === accountId ? chatsRef.current : [] })
  if (repositoryRef.current?.accountId !== accountId) return
  // Rejoin external updates delivered during the repository wait, including a
  // complete tuple accepted before React has committed either publication.
  const current = chatsRef.current
  // published may contain a local optimistic tuple copied before the await.
  // Rebase on the actual service rows and current owner, not that captured merge:
  // a legitimate rollback during the write must not become an old "server" row.
  const rebased = rebaseProjectedRows(published, fetched, current, isConversationDeleted)
  // A repository wait can outlive a new selection. Decide against that selection
  // at publication time; absence from the captured list is not a removal fact.
  // Keep the original revocation when applyFetchedChatList already retired its
  // ledger entry, while still consulting the live membership/deletion facts.
  const selectedChatId = activeChatIdRef.current
  const revokeSelected = shouldRevokeLiveSelection(
    ledger, selectedChatId, { activeChatId, revokeMissingActive }, fetched, options, isConversationDeleted,
  )
  const merged = mergeFetchedChatsPreservingActiveLocal(rebased, current, selectedChatId,
    { preserveMissingActive: !revokeSelected })
  const pendingReads: Array<() => void> = []
  const acknowledged = acknowledgeOnScreenChatRows(merged, {
    current, onScreen: isChatOnScreen, canAcknowledge, visibleSeqOf,
    deferPersist: (persist) => pendingReads.push(persist),
  })
  acceptRows(accountId, shareRows(current, acknowledged))
  updateProjectionRemovalFacts(context, accountId, publishSnapshot)
  for (const persist of pendingReads) persist()
  if (revokeMissingActive && activeChatId && activeChatId !== selectedChatId) onActiveRevoked(activeChatId)
  if (revokeSelected && selectedChatId) onActiveRevoked(selectedChatId)
}

function shouldRevokeInitialSelection(
  ledger: ChatListProjectionLedger, activeChatId: string | null, fetched: readonly ChatItem[],
  options: ChatProjectionPublishOptions, isConversationDeleted: ChatProjection['isConversationDeleted'] | undefined,
): boolean {
  return !!activeChatId && !!isConversationDeleted?.(activeChatId) || ledger.shouldRevokeActive({
    activeChatId, fetched, requestSeq: options.requestSeq, preserveMissingActive: options.preserveMissingActive,
  }) && (!options.revokedMembership || options.revokedMembership(activeChatId!))
}

function rebaseProjectedRows(
  published: readonly ChatItem[], fetched: readonly ChatItem[], current: readonly ChatItem[],
  isConversationDeleted: ChatProjection['isConversationDeleted'] | undefined,
): ChatItem[] {
  const serviceById = new Map(fetched.map(row => [row.id, row]))
  const currentById = new Map(current.map(row => [row.id, row]))
  return published.flatMap(row => {
    if (isConversationDeleted?.(row.id)) return []
    const source = serviceById.get(row.id) ?? currentById.get(row.id)
    return source ? [source] : []
  })
}

function shouldRevokeLiveSelection(
  ledger: ChatListProjectionLedger, selectedChatId: string | null,
  { activeChatId, revokeMissingActive }: { activeChatId: string | null; revokeMissingActive: boolean },
  fetched: readonly ChatItem[], options: ChatProjectionPublishOptions,
  isConversationDeleted: ChatProjection['isConversationDeleted'] | undefined,
): boolean {
  return !!selectedChatId && (!!isConversationDeleted?.(selectedChatId)
    || ((selectedChatId === activeChatId && revokeMissingActive) || ledger.shouldRevokeActive({
      activeChatId: selectedChatId, fetched, requestSeq: options.requestSeq, preserveMissingActive: options.preserveMissingActive,
    })) && (!options.revokedMembership || options.revokedMembership(selectedChatId)))
}

function updateProjectionRemovalFacts(
  { ownerRef, repositoryRef, requestSeqRef }: ChatProjectionPublishContext, accountId: string, publishSnapshot: ChatProjectionPublish,
): void {
  const binding = ownerRef.current
  if (binding?.accountId === accountId) publishChatRemovalFacts(accountId, id =>
    ownerRef.current === binding && repositoryRef.current?.accountId === accountId
    && (binding.owner.isConversationDeleted(id) || binding.owner.isMembershipRevoked(id) || binding.owner.isConversationArchived(id)), async ids => {
      if (ownerRef.current !== binding || repositoryRef.current?.accountId !== accountId) return
      const rows = await binding.owner.readRestoredLayoutMemberships(ids, readProjectionCursor(repositoryRef.current), currentAuthSessionSignal())
      if (rows !== null && ownerRef.current === binding && repositoryRef.current?.accountId === accountId) {
        await publishSnapshot(rows, binding.owner.identities, { requestSeq: ++requestSeqRef.current, notify: false,
          preserveMissingActive: false, revokedMembership: binding.owner.isMembershipRevoked })
      }
    })
}

function useProjectionVisibilityActions(
  ownerRef: MutableRefObject<ChatProjectionOwner | null>,
  publish: ChatProjectionPublish,
  { requestSeqRef, repositoryRef, chatsRef, getRepository, ledger }: Pick<ChatProjectionBindingDeps,
    'requestSeqRef' | 'repositoryRef' | 'chatsRef' | 'getRepository' | 'ledger'>,
) {
  const confirmPersonalHiding = useCallback(async (accountId: string, receipt: PersonalConversationStateReceipt) => {
    const binding = ownerRef.current
    if (!binding || binding.accountId !== accountId) throw new Error('Conversation projection is not attached')
    const rows = await binding.owner.confirmPersonalHiding(receipt, currentAuthSessionSignal())
    if (ownerRef.current !== binding) return
    await publish(rows, binding.owner.identities, { requestSeq: ++requestSeqRef.current,
      notify: false, preserveMissingActive: true })
  }, [ownerRef, publish, requestSeqRef])

  const isHideReceiptSuperseded = useCallback((accountId: string, receipt: PersonalConversationStateReceipt) => {
    if (repositoryRef.current?.accountId !== accountId) return false
    const row = chatsRef.current.find(chat => chat.id === receipt.chat_id)
    return row?.conversation_hidden_at === null && row.conversation_visibility_revision !== undefined
      && compareStamp(row.conversation_visibility_revision, receipt.account_revision) > 0
  }, [chatsRef, repositoryRef])

  const confirmPersonalDeletion = useCallback(async (accountId: string, receipt: PersonalConversationDeletion): Promise<boolean> => {
    const binding = ownerRef.current
    if (!binding || binding.accountId !== accountId) return false
    binding.owner.confirmPersonalDeletion(receipt) // Synchronous, before any older result can publish.
    publishChatRemoved(accountId, receipt.chat_id)
    ledger.forgetChat(receipt.chat_id)
    const repository = await getRepository()
    if (ownerRef.current !== binding || repository.accountId !== accountId) return false
    await repository.transaction(transaction => transaction.delete('chat', [accountId, receipt.chat_id]))
    return ownerRef.current === binding
  }, [getRepository, ledger, ownerRef])

  return { confirmPersonalHiding, isHideReceiptSuperseded, confirmPersonalDeletion }
}

export function useChatProjectionBinding(deps: ChatProjectionBindingDeps) {
  const { ledger, repositoryRef, getRepository, chatsRef, activeChatIdRef, requestSeqRef, setChats, onActiveRevoked, canAcknowledge, visibleSeqOf } = deps
  const ownerRef = useRef<ChatProjectionOwner | null>(null)
  // All list writers share chatsRef's owner; React is its subscribed view.
  // The ref must advance synchronously, including legitimate lower-version rollback.
  const acceptRows = useCallback((accountId: string, rows: ChatItem[]) => {
    if (repositoryRef.current?.accountId !== accountId) return
    setChats(rows)
    chatsRef.current = rows
  }, [repositoryRef, chatsRef, setChats])

  const ownerFor = useCallback((accountId: string): ChatProjection => {
    if (ownerRef.current?.accountId !== accountId) {
      ownerRef.current?.owner.reset() // 换账号即换属主(store 不跨账号留存)
      ownerRef.current = { accountId, owner: createChatProjection(accountId, {
        rows: () => chatsRef.current,
        identity: (id) => repositoryRef.current?.accountId === accountId ? imSelectors.identitiesById(repositoryRef.current.snapshot())[id] : undefined,
        durable: () => repositoryRef.current?.accountId === accountId ? readDurableList(repositoryRef.current) : null,
      }) }
    }
    return ownerRef.current.owner
  }, [chatsRef, repositoryRef])

  /** `revokedMembership` 是增量那一路的另一半判据:要**权威的成员行 tombstone**,不是整表缺席(#4314)。 */
  const publish = useCallback(function publishSnapshot(
    fetched: readonly ChatItem[],
    identities: IdentityPublication,
    options: ChatProjectionPublishOptions,
  ): Promise<void> {
    return publishProjectionSnapshot({
      ledger, repositoryRef, getRepository, chatsRef, activeChatIdRef, requestSeqRef,
      canAcknowledge, visibleSeqOf, onActiveRevoked, ownerRef, acceptRows,
    }, fetched, identities, options, publishSnapshot)
  }, [ledger, activeChatIdRef, canAcknowledge, visibleSeqOf, chatsRef, getRepository, onActiveRevoked, acceptRows, repositoryRef, requestSeqRef])

  /** 冷启快照:一次「哪些会话属于我」的读 + 与增量同一套族读 ⇒ 2 波(spec I7,没有第二条拉取路)。 */
  const hydrate = useCallback((accountId: string) => ownerFor(accountId)
    .hydrate(readProjectionCursor(repositoryRef.current), currentAuthSessionSignal()), [ownerFor, repositoryRef])

  const hasDeletedConversation = useCallback((accountId: string, chats: readonly ChatItem[]) =>
    chats.some(chat => ownerFor(accountId).isConversationDeleted(chat.id)), [ownerFor])

  // Capture this account's owner now; a queued commit must never re-enter ownerFor after an account switch.
  const identityPublication = useCallback((accountId: string) => ownerFor(accountId).identities, [ownerFor])
  deps.conversations.readSeqsOf = (chatId) => ownerRef.current?.owner.memberReadSeqs(chatId)

  const { confirmPersonalHiding, isHideReceiptSuperseded, confirmPersonalDeletion } = useProjectionVisibilityActions(
    ownerRef, publish, { requestSeqRef, repositoryRef, chatsRef, getRepository, ledger },
  )

  /** A conversation named before the list holds it (a topic I just made, a link to one I just joined): read its row,
   * the same list_rows re-read a channel `row` event makes. */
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
      topics: { renewListListener, subscribe: subscribePrivateTopic, unsubscribe: handle => unsubscribePrivateTopic(handle as PrivateTopicHandle) },
    })
  }, [ownerFor, publish, repositoryRef, requestSeqRef])

  // ⚠️ 必须**稳定**:返回新字面量 ⇒ 依赖它的 effect 与 useCallback 每渲染都重建 ⇒ 订阅/渲染循环
  // (实测:第一版返回字面量,chatSelectionIntent4314 直接跑到 heap OOM)。
  return useMemo(() => ({ hydrate, identityPublication, publish, attach, hasDeletedConversation, confirmPersonalHiding, isHideReceiptSuperseded, confirmPersonalDeletion, readRows }), [hydrate, identityPublication, publish, attach, hasDeletedConversation, confirmPersonalHiding, isHideReceiptSuperseded, confirmPersonalDeletion, readRows])
}
