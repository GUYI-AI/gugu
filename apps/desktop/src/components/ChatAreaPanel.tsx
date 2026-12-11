import { messageForUser } from '@/lib/userFacingError'
import { notificationAudience } from './chat/notificationAudience'
import { PhoneConversationHeading } from '../mobile/chat/PhoneConversationHeading'
import { PhoneGroupAgentCreation } from '../mobile/chat/PhoneNewSession'
import { viewAnchor } from '@renderer/features/sidebar/inner-sidebar-anchor'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useMessageQuote } from '@/hooks/useMessageQuote'
import { GroupRenameContext, useChatCommands } from './chat/use-chat-commands'
import { useState, useRef, useEffect, useCallback, useMemo, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { FlowListHandle } from '@/lib/flowList'
import { PhoneChatChevronLeft } from '@/lib/icons'
import { useImPageTab } from '../lib/shellTab'
import { useActiveChatIdentity, useChatStore, useChatsWhile } from '../store/chatContext'
import { ChatLineScope } from '../store/chatLineScope'
import { usePresentedUnreadEntry } from '../lib/chatUnreadStreamNavigation'
import { useAuth } from '../store/auth'
import type { AgentConversationActivity, MessageItem } from '@gugu/core/shared/types/chat'
import { useSourceMessageReveal } from '../hooks/useSourceMessageReveal'
import { useRoomCollab } from '../hooks/useRoomCollab'
import { LiveForwardMessageDialog } from './chat/ForwardMessageDialog'
import { useForwardToChats, type ForwardNote } from './chat/forwardToChats'
import { AUTOMATION_TEST_IDS } from '../lib/automationDom'
import { requestGroupAgentCreation, UI_EVENTS } from '../lib/uiEvents'
import { buildGroupRosterCandidates } from '../lib/mention'
import { topicMentionCandidates } from './chat/topicMentionModels'
import { resolveGroupRunningIndicator } from '../lib/agentRunningStatusModels'
import { groupRunningTokens, latestSpokeAt } from '../lib/groupRunningTokenModels'
import { useReadReceiptPanel } from '@/hooks/useReadReceiptPanel'
import { useMessageDelivery } from '@/hooks/useMessageDelivery'
import { AgentConversationNoticeSlot } from './AgentTurnFailureBar'
import { RunningBarSlot, RunningTokenBar } from './RunningTokenBar'
import { useAgentDisplayStatuses, useAgentRecentActivity } from '../hooks/useAgentDisplayStatus'
import { useMessageFilePreview } from './chat/useMessageFilePreview'
import type { MemberProfileChatTarget } from './MemberProfileCard'
import { useShownAgentStatus } from './chat/useAgentsOnCloudComputer'
import { MessageMemberProfileLayer } from './chat/MessageMemberProfileCard'
import { useMessageProfileCard } from '../hooks/useMessageProfileCard'
import { AgentCardMentionScope } from './chat/AgentCardMentionScope'
import { ReadReceiptPopover } from './ReadReceiptPopover'
import { useListenModeEditControls } from './chat/useListenModeEditControls'
import { groupRoleRevision, useGroupChatSettings } from './chat/useGroupChatSettings'
import { RightPanel } from './chat/RightPanel'
import { useMessageMemberProfiles } from '../hooks/useMessageMemberProfiles'
import { ChatMessageComposer, type ChatMessageComposerProps, type ComposerAttachAction } from './chat/ChatMessageComposer'
import { ChatMessageList, type MessageListRowProps } from './chat/ChatMessageList'
import { PinnedWidgetWindow } from './chat/PinnedWidgetWindow'
import { useChatRows } from './chat/chatRows'
import { usePendingAgentCards } from '../lib/messages/pendingAgentCardBridge'
import { MessageLoadFailure } from './chat/MessageLoadFailure'
import { ChatBottomDock } from './chat/ChatBottomDock'
import { MentionJump } from './chat/ConversationUnreadJumps'
import { useMentionJump } from './chat/useMentionJump'
import { useConversationMentionAttention, visibleMentionTarget } from '../lib/messages/mentionJumpSource'
import { isAppActive } from '../lib/messages/onScreenChat'
import { PhoneRoomComposerControls } from '../mobile/chat/PhoneRoomComposerControls'
import { PhoneGroupEmpty } from '../mobile/chat/PhoneGroupEmpty'
import { PhoneMessagesEmpty } from '../mobile/chat/PhoneMessagesEmpty'
import { ChatHeaderActions } from './chat/ChatHeaderActions'
import { useChatAreaMessageViewport } from './chat/useChatAreaMessageViewport'
import { sessionComposerDockBandClassName } from '../session/renderer/features/sessions/session-composer-styles'
import { GroupTabContent } from './appSlot/GroupTabContent'
import { useChatOpener } from './appSlot/useChatOpener'
import { ChatPaneContent, ChatTabPage, ChatTabPortals } from './appSlot/ChatTabHosts'
import { TabBarAddMenu } from '../session/renderer/features/sessions/tab-bar-actions'
import { useMobxReading } from '../lib/mobxReadable'
import { folderItem } from '../session/renderer/features/chats/chat-tabs/chat-panel-item'
import { closeInfoTab, focusedChatTab, infoTabOf, openInfoTab, openPanelItem, panelFull, panelTabsOf, setPanelFull, showChatOnly, type ChatPanelTab } from '../session/renderer/features/chats/chat-tabs/chat-layouts'
import { openTopicChat, useTopicSurface } from '@/hooks/useTopicSurface'
import { chatDisplayName, isRoomChat } from '@gugu/core/shared/ui/chatModels'
import { useAgentFloodNotice } from '@/hooks/useAgentFloodNotice'
import { useToast } from './toastContext'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { ChatAreaEmpty } from './chat/ChatAreaEmpty'
import { PaneHeader } from './ui/Pane'
import { ChatBlockHead } from './chat/ChatBlockHead'
import { useMessageSelectMode } from './chat/useMessageSelectMode'
import { IconButton } from './ui/IconButton'
import { ChatTailNotice } from './chat/ChatTailNotice'
import { useChatSearch } from './chat/useChatSearch'
import { searchInChat } from '@renderer/features/global-search/search-session'
export { ChatNotificationLevelControl } from './chat/ChatNotificationLevelControl'
import { ChatSettingsPanel } from './chat/ChatSettingsPanel'
interface ChatAreaPanelProps {
  imPage?: boolean // see useImPageTab
  /** 这块面显示哪条会话:对话页给列表选中的那条,「助理」App 给和它的私聊(#7199);不给 = 跟着那条活的线(store/chatLineScope.tsx)。 */
  chatId?: string | null
  viewportKey?: string
  /** The main navigation route owns unscoped unread requests; explicit panes receive their scroller. */
  navigationTarget?: boolean
  /** 常驻但不可见(新建 agent/任务的创建面盖在它上面):与切到别的 tab 同一套门控 —— 不算「看见」、不接全局快捷键。 */
  hidden?: boolean
  mobile?: boolean
  // @@@chat-open-nonce (#461) - changes each time the chat pane is (re)opened on mobile, even for the same
  // chat (where activeChatId doesn't change). Used to re-trigger the scroll-window reset (collapse + bottom).
  openNonce?: number
  onBack?: () => void
  /** #7199「助理」App 里那块:头栏只在搜索时出现(头像、搜索、设置在 App 自己那一排),输入框「和 X 聊天」+「+」;typing = 接在消息流末尾、取代运行条的「它在处理」。 */
  chrome?: { placeholder?: string; attachGlyph: ReactNode; attachMenu?: readonly ComposerAttachAction[]; typing?: ReactNode; composerHeader?: ReactNode; hideRunningStatus?: boolean;runtimeReady?:boolean }
  /** Block tab-strip slots for actions, title, topics and right-panel tabs; absent on standalone/phone headers. */
  blockHost?: { actions: HTMLElement | null; icon: HTMLElement | null; title: HTMLElement | null; tabs: HTMLElement | null }
  onOpenUserChat?: (target: MemberProfileChatTarget) => void; onOpenSessionpageAgentFile?: (agentUserId: string, path: string) => Promise<void>
}
// ── ChatAreaPanel ──────────────────────────────────────────────────────────────

export function ChatAreaPanel({ chatId, ...surface }: ChatAreaPanelProps) {
  return chatId === undefined ? <ChatAreaSurface {...surface} /> : <ChatLineScope chatId={chatId}><ChatAreaSurface {...surface} /></ChatLineScope>
}

function ChatAreaSurface({ viewportKey = 'chats', imPage = false, navigationTarget = false, hidden = false, mobile = false, openNonce, onBack, chrome, blockHost, onOpenUserChat }: Omit<ChatAreaPanelProps, 'chatId'>) {
  const { toast } = useToast()
  const { t } = useTranslation('messaging')
  const activeChat = useActiveChatIdentity()
  const { identitiesById, activeChatId, messages, loadingMessages, messageWindowReady, messagesError, refreshMessages, sendMessage, toggleReaction, memberReadSeqs, deleteMessage, sendAttachments, pinChat, deleteChat, leaveGroup, setChatNotificationLevel, loadOlderMessages, messageWindow, unreadEntry, jumpToUnreadEntry, loadNewerMessages, loadMessageAnchor, returnToLatestMessages, markMessageVisible, setFollowingTail, threadScope } = useChatStore('identitiesById', 'activeChatId', 'messages', 'loadingMessages', 'messageWindowReady', 'messagesError', 'refreshMessages', 'sendMessage', 'toggleReaction', 'memberReadSeqs', 'deleteMessage', 'sendAttachments', 'pinChat', 'deleteChat', 'leaveGroup', 'setChatNotificationLevel', 'loadOlderMessages', 'messageWindow', 'unreadEntry', 'jumpToUnreadEntry', 'loadNewerMessages', 'loadMessageAnchor', 'returnToLatestMessages', 'markMessageVisible', 'setFollowingTail', 'threadScope')
  const { user, status: authStatus } = useAuth()
  const surfaceTab = useImPageTab(imPage), surfaceVisible = surfaceTab === 'chats' && !hidden; usePresentedUnreadEntry(unreadEntry, surfaceVisible)
  const surfaceElement = useRef<HTMLDivElement>(null)
  const [showHeaderMenu, setShowHeaderMenu] = useState(false)
  useChatSearch(activeChatId, surfaceVisible && !!activeChatId, surfaceElement)
  const filePreviewCloseRef = useRef<() => void>(() => {})
  const { quote: quoteText, setQuote: setQuoteText, onQuote: handleQuote } = useMessageQuote(activeChatId, id => identitiesById[id ?? '']?.display_name ?? '', t('chatArea.attachment'))
  // @@@message-forward (#899) / @@@multi-select (#988) - messages pending forward; single-forward
  // sets [msg], batch sets the selected list. Opens ForwardMessageDialog when non-empty.
  const [forwardMessages, setForwardMessages] = useState<MessageItem[]>([])
  // @@@avatar-click-mention (#518) - clicking an agent avatar in the group bar sets this; ChatMessageComposer
  // consumes it (insert "@name " + register the mention target) then clears via onMentionInserted.
  const [mentionToInsert, setMentionToInsert] = useState<{ id: string; name: string; keepSelection?: true } | null>(null)
  // @@@whisper (#820) — 悄悄话目标：设置后 ChatMessageComposer 进入悄悄话模式，发送强制 isWhisper+toUserIds。
  const [whisperTarget, setWhisperTarget] = useState<{ userId: string; displayName: string } | null>(null)
  const messageProfile = useMessageProfileCard()
  const peerIdentity = identitiesById[activeChat?.peer_user_id ?? '']
  const isGroupChat = activeChat?.kind === 'group'
  const signedPhoneGroup = mobile && imPage && isGroupChat && !threadScope.rootId && !chrome && !blockHost
  // @@@5856 场所型会话 = 群 + 话题:都有自己的名字、成员、文件与响应档位。头栏的搜索/工作区/成员
  // 三颗按钮问的是这个,不是「是不是群」。判据的唯一真源在 @gugu/core/shared/ui/chatModels。
  const isRoomChatSurface = activeChat ? isRoomChat(activeChat.kind) : false
  // 场所型(群/话题)读自己的 name/avatar;私聊读对端。名字与对话列表、⌘K 面板、「来自 X」同一个函数(chatDisplayName)。
  const activeChatName = activeChat ? chatDisplayName(activeChat, peerIdentity?.display_name) : ''
  const shownActiveChatName = useShownAgentName({ name: activeChatName, createdAt: !isRoomChatSurface && peerIdentity?.type === 'agent' ? peerIdentity.created_at ?? undefined : undefined })
  const activeChatAvatar = isRoomChatSurface ? (activeChat?.avatar ?? null) : (peerIdentity?.avatar ?? null)
  // The file preview is the one surface beside the chat; info, folder and Apps are tabs of the line (chat-tabs, owner 10-26).
  const closeRightSurfaces = useCallback(() => {
    filePreviewCloseRef.current()
  }, [])
  // @@@message-forward (#899) - open the forward picker; the dialog calls handleForwardTo to fan out.
  const handleForward = useCallback((msg: MessageItem | readonly MessageItem[]) => setForwardMessages([msg].flat()), []) // #2581 a send forwards whole

  const filePreview = useMessageFilePreview({ onForward: handleForward, mobile, visible: surfaceVisible, closeRightSurfaces, toast })
  const openFilePreview = filePreview.open
  filePreviewCloseRef.current = filePreview.close
  const handleOpenSettingsDrawer = useCallback(() => { if (activeChatId) openInfoTab(activeChatId) }, [activeChatId])
  const openConversationOrAgentSettings = handleOpenSettingsDrawer
  // #1319 — anchor for the header ⋯ menu. The menu is portalled to document.body and positioned with
  // position:fixed off this button's rect, so an ancestor's overflow:hidden (the header) can't clip it.
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  // @@@chat-view-window (#461) - 消息列表(lib/flowList.ts)自己管滚动位置;这是它的命令式句柄(定位 / 贴底)。
  const listRef = useRef<FlowListHandle | null>(null)
  // #1708 来源消息跳转高亮：被点的消息 id（闪一下后清空）。
  const [flashMessageId, setFlashMessageId] = useState<string | null>(null)
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isAtBottomRef = useRef(true)

  // The room's roster is a replica (hooks/useRoomCollab): null until read, its own cache, refreshed by its events.
  const loadNotificationRules = useCallback(() => activeChatId ? notificationAudience.refresh(activeChatId) : Promise.resolve(), [activeChatId])
  const { snapshot: groupCollabSnapshot, error: groupCollabError, reload: loadGroupCollab, authorityRevision } = useRoomCollab(isRoomChatSurface ? activeChatId ?? null : null, activeChat?.kind === 'topic' ? 'topic' : 'group', activeChat?.source_chat_id ?? null, openNonce, loadNotificationRules)

  // Reset transient state when active chat changes
  useEffect(() => {
    // @@@1503 — 右侧 surface 关闭归一到 closeRightSurfaces()(workspace/history/groupThread/agentSettings/drawer/
    // announce 一把全关)。原先这里只零散关 drawer/announce/workspace、**漏了 showAgentSettings**(+ history/
    // groupThread 在下方第二个 effect 里)→ 在 A 会话开着 Agent 设置面板时切到 B,面板残留泄漏。归一后切会话与
    // opener 走同一 SSOT helper;下方冗余的第二个 reset effect 一并删除。
    closeRightSurfaces()
    setShowHeaderMenu(false)
    isAtBottomRef.current = true
    messageProfile.card.close()
    setWhisperTarget(null)
    // @@@chat-open-nonce (#461) - also reset on mobile reopen of the SAME chat (openNonce bump), where
    // activeChatId is unchanged — so isAtBottomRef doesn't stay stale-false from a prior scroll-up.
  }, [activeChatId, isRoomChatSurface, openNonce, closeRightSurfaces, messageProfile.card])

  // A chat's tabs (a group's, a topic's, a private chat's — 主人 10-05) hold Apps' pages and files, the folder among them
  // (真源 §2.4), beside the messages on the task's tab engine (chat-tabs/chat-layouts): asked of the chat every way in.
  const opener = useChatOpener(activeChatId, undefined, undefined, activeChat?.source_chat_id ?? activeChatId) // a topic's files are its source line's
  const inBlock = Boolean(blockHost)
  const tabs = useMobxReading(() => {
    if (!activeChatId) return { page: null as ChatPanelTab | null, chatUp: true, infoShown: false }
    const panels = panelTabsOf(activeChatId)
    const focused = focusedChatTab(activeChatId)
    const full = panels.find((tab) => panelFull(activeChatId, tab.tabId)) ?? null
    const info = infoTabOf(activeChatId)
    return { page: full, chatUp: inBlock ? !full : focused?.kind !== 'panel', infoShown: inBlock ? Boolean(info?.shown) : focused?.kind === 'info' }
  }, [activeChatId, inBlock])
  const handleOpenFolder = useCallback(() => {
    if (activeChatId) {
      closeRightSurfaces()
      openPanelItem(activeChatId, folderItem())
    }
  }, [activeChatId, closeRightSurfaces])
  // A block draws its shown tabs in the engine's slots; without a strip, one focused page covers the chat.
  const coverChat = (page: ReactNode) => mobile ? <RightPanel>{page}</RightPanel> : <div className="absolute inset-0 z-20 flex flex-col bg-[var(--bg)]">{page}</div>
  const inTabs = (infoPage: () => ReactNode) => !activeChatId ? null : blockHost ? <ChatTabPortals chatId={activeChatId} panel={panelContent} info={infoPage} /> : <ChatTabPage chatId={activeChatId} panel={(tab) => coverChat(panelContent(tab))} info={() => coverChat(infoPage())} />
  const panelContent = (tab: ChatPanelTab) => activeChatId ? <GroupTabContent chatId={activeChatId} tabId={tab.tabId} item={tab.item} tabbed={Boolean(blockHost)} inWindow={tab.inWindow} mobile={mobile} visible={surfaceVisible} onForward={handleForward} onOpenWith={opener.openWith} /> : null

  const topicSurface = useTopicSurface({
    chat: activeChat, messages,
    lineSettled: !loadingMessages && !messageWindow?.hasNewer, refreshLine: refreshMessages,
    onCreateFailed: (error) => toast(t('topic.openFailed'), 'error', safeFailureLine(String((error as Error)?.message ?? error))),
  })
  const agentFlood = useAgentFloodNotice(activeChatId, messages)

  // @@@1503 — 原「切换聊天关历史/群 thread 面板」那个 reset effect 已并入上方主 reset 的
  // closeRightSurfaces()(history/成员列表都在 helper 内),reset 路径归一到单一 SSOT。

  const handleMessageVisible = useCallback((message: MessageItem) => {
    if (surfaceVisible && message.chat_id === activeChatId) markMessageVisible(message)
  }, [activeChatId, surfaceVisible, markMessageVisible])

  // @@@multi-select (#988) - 多选模式、选中集和批量动作。
  const { selectMode, selectedIds, exitSelectMode, enterSelectMode, toggleSelect, handleBatchForward, handleBatchDelete } = useMessageSelectMode({ activeChatId, mobile, messages, deleteMessage, setForwardMessages })

  // @@@message-forward (#899) / @@@multi-select (#988) - fan out every pending message into every
  // selected target chat. On success (and if we were in batch select), leave select mode.
  const forwardTo = useForwardToChats()
  const handleForwardTo = useCallback(async (targetChatIds: string[], note: ForwardNote, sent: (chatId: string) => void) => {
    if (forwardMessages.length === 0) return
    // Several picked messages read in the order they were said, however they were ticked.
    const pieces = [...forwardMessages].sort((a, b) => a.seq - b.seq).map(message => ({ kind: 'message' as const, message }))
    await forwardTo(pieces, targetChatIds, note, sent)
    if (selectMode) exitSelectMode()
  }, [forwardMessages, selectMode, exitSelectMode, forwardTo])

  // Listen for RPC-triggered quote
  useEffect(() => {
    const handler = (e: Event) => {
      const { messageId, senderName = '', content, source } = (e as CustomEvent<NonNullable<ChatMessageComposerProps['quoteContent']>>).detail
      setQuoteText({ messageId, senderName, content, source })
    }
    window.addEventListener(UI_EVENTS.quoteMessage, handler)
    return () => window.removeEventListener(UI_EVENTS.quoteMessage, handler)
  }, [setQuoteText])

  const handleDelete = useCallback((messageId: string) => {
    deleteMessage(messageId).catch((err: unknown) => {
      console.error('[ChatAreaPanel] deleteMessage failed', err)
    })
  }, [deleteMessage])

  const pendingAgentCards = usePendingAgentCards(activeChatId)
  const { rows: chatListRows, listedMessages } = useChatRows(messages, pendingAgentCards, user?.id)
  const chatResetKey = `${activeChatId ?? ''}#${openNonce ?? 0}#${messageWindow?.viewVersion ?? 0}`
  const onHistoryError = useCallback((error: unknown) => toast(messageForUser(error, { fallback: t('chatArea.loadFailedTitle'), scope: 'chat/history' }), 'error'), [toast, t])
  const { scrollerRef, setScrollerRef, openLocation, revealMessage, onAtBottomChange, pinToBottom, followTail, emptyMessageViewport, dismissMobileComposer, phonePickerOpen, setPhonePickerOpen, onMessageAreaTap } = useChatAreaMessageViewport({
    line: { messages, messageWindow, unreadEntry, setFollowingTail, loadMessageAnchor, loadOlderMessages, loadNewerMessages, returnToLatestMessages },
    chatId: activeChatId, messageIds: chatListRows.map((row) => row.message.id), listedMessages, resetKey: chatResetKey, activationKey: `${activeChatId ?? ''}#${openNonce ?? 0}`,
    viewportKey, remember: true, navigate: surfaceVisible, navigationTarget, listRef, isAtBottomRef, setFlashMessageId, flashTimerRef, onError: onHistoryError,
  })

  const mentionPresented = surfaceVisible && tabs.chatUp && (inBlock || !tabs.infoShown) && isRoomChatSurface
  const mentionAttention = useConversationMentionAttention(user?.id, activeChatId, mentionPresented)
  const mentionHead = mentionAttention?.head_seq
  const acknowledgeMention = mentionAttention?.acknowledge
  const observeMention = useCallback((members: readonly MessageItem[], stillVisible: () => boolean) => {
    const roomIsForeground = () => isAppActive() && scrollerRef.current?.ownerDocument.visibilityState === 'visible'
    if (!user?.id || !activeChatId || mentionHead == null || !roomIsForeground() || !stillVisible()) return
    for (const member of members) {
      const target = visibleMentionTarget(member, user.id, activeChatId, mentionHead)
      if (!target) continue
      void acknowledgeMention?.(target, roomIsForeground).catch(onHistoryError)
      break // One rendered album is one mention.
    }
  }, [activeChatId, user?.id, mentionHead, acknowledgeMention, onHistoryError, scrollerRef])
  const showMentionJump = mentionPresented && !!mentionAttention?.oldest && mentionAttention.count > 0
  const mentionJump = useMentionJump({
    accountId: user?.id, chatId: activeChatId, visible: mentionPresented,
    oldest: mentionAttention?.oldest ?? null, scrollerRef,
    onError: onHistoryError,
  })

  // #1708 来源消息(群右栏工作区 App 的 gugu.showMessage):不在加载段里的先按锚点载进来,再定位 + 闪烁;载不到 → fail-loud toast。
  const showMessage = useSourceMessageReveal({
    activeChatId, viewportKey, navigationTarget, enabled: surfaceVisible, ready: tabs.chatUp && messageWindowReady,
    onNavigate: () => {
      if (activeChatId && tabs.page) setPanelFull(activeChatId, tabs.page.tabId, false)
      else if (activeChatId && mobile) showChatOnly(activeChatId)
    },
    setFlashMessageId, flashTimerRef, revealMessage,
    onMissing: () => toast(t('chatArea.source.notVisible'), 'error'),
  })


  const groupRename = useChatCommands({
    chatId: activeChatId, visible: surfaceVisible, surface: surfaceElement,
    isGroup: isGroupChat, snapshot: groupCollabSnapshot,
    openSettings: handleOpenSettingsDrawer, jumpToLatest: pinToBottom,
  })

  const handleReaction = useCallback((messageId: string, emoji: string) => {
    void toggleReaction(messageId, emoji).catch((error: unknown) => toast(t('message.actions.react'), 'error', safeFailureLine(String((error as Error)?.message ?? error))))
  }, [toggleReaction, toast, t])

  const groupAgentIds = useMemo(() => groupCollabSnapshot?.agents.map((agent) => agent.id) ?? [], [groupCollabSnapshot?.agents])
  // 主输入框能点名谁 = 这条线自己的名册;话题还能点来源线的人(被 @ 就是被拉进来,服务端触发器只认来源线成员)。
  const roster = useMemo(() => groupCollabSnapshot ? buildGroupRosterCandidates(groupCollabSnapshot, identitiesById) : [], [groupCollabSnapshot, identitiesById])
  const sourceChat = useChatsWhile(activeChat?.kind === 'topic').find((chat) => chat.id === activeChat?.source_chat_id)
  const composerGroupMembers = useMemo(() => activeChat?.kind !== 'topic' ? roster
    : topicMentionCandidates(roster, sourceChat?.member_user_ids, activeChat.member_user_ids, identitiesById), [roster, activeChat?.kind, activeChat?.member_user_ids, sourceChat?.member_user_ids, identitiesById])
  // One presence subscription per agent drives headers, roster and profile cards.
  const groupAgentStatuses = useAgentDisplayStatuses(groupAgentIds)
  const shownAgent = useShownAgentStatus() // #7199 画头像 / 状态字用的那一份;在跑、提醒照旧读原读数
  const groupAgentRecentActivity = useAgentRecentActivity(groupAgentIds)
  // 群(话题)的运行 token:输入框上方那一排运行条。
  const groupRunTokens = groupRunningTokens({ agents: groupCollabSnapshot?.agents ?? [], statuses: groupAgentStatuses, identities: identitiesById, currentUserId: user?.id, recentActivity: groupAgentRecentActivity, spokeAt: latestSpokeAt(messages) })
  // 群 thread panel 的运行中占位指示器:DM 里就是本会话那个 agent,群里挑「任一成员在跑」里的第一个来画身份(纯函数在 agentRunningStatusModels)。
  const activeAgentActivity = useMemo<AgentConversationActivity | null>(
    () => isRoomChatSurface
      ? resolveGroupRunningIndicator({ chatId: activeChatId, threadRootId: threadScope.rootId, agentIds: groupAgentIds, statuses: groupAgentStatuses, identities: identitiesById })
      : null,
    [isRoomChatSurface, activeChatId, groupAgentIds, groupAgentStatuses, identitiesById, threadScope.rootId],
  )
  const shownAgentStatuses = useMemo(() => shownAgent.statuses(groupAgentStatuses), [shownAgent, groupAgentStatuses])
  const messageMemberProfiles = useMessageMemberProfiles({ chat: activeChat, userId: user?.id, roster: groupCollabSnapshot, agentStatuses: shownAgentStatuses, identitiesById, messages })

  // @@@1577 phase3 — canonical (chat,thread) 键单一派生(消手拼 chatId:rootId)。
  // @@@acp-stream (#966)/@@@1577 — 流式首 chunk 引导 started activity（#2115 god-file 抽取,行为不变,详见 hook 头注）。
  const { recipientFacts, deliveryWaits } = useMessageDelivery(messages, memberReadSeqs, messageMemberProfiles)
  const { readReceiptHandle, receiptOf } = useReadReceiptPanel({ chatId: activeChatId, messages, memberReadSeqs, memberProfiles: messageMemberProfiles, recipientFacts, deliveryWaits })
  const groupSettings = useGroupChatSettings(isRoomChatSurface ? activeChatId : null, groupRoleRevision(groupCollabSnapshot), authorityRevision)
  const messageListenEditControlsFor = useListenModeEditControls({ chatId: isRoomChatSurface ? activeChatId : null, currentUserId: user?.id ?? null, settings: groupSettings.settings, onAuthorityReload: groupSettings.reload, onReload: loadGroupCollab })
  const drawerMemberProfiles = useMemo(() => Object.values(messageMemberProfiles).filter((profile) => profile.membership !== 'former'), [messageMemberProfiles])

  // #2098 owner 定:已读回执逐条显示 → 去掉原「只挂末条」的 lastOwnMessageId/threadLastOwnMessageId 计算。
  // 每条本人消息独立按 is_mine 显环;sending/failed/retracted/read=0 由气泡内既有门(MessageBubble)逐条滤除。
  const rowProps = useMemo<MessageListRowProps>(() => ({
    rows: chatListRows,
    messages: listedMessages,
    mobile,
    flashMessageId,
    memberReadSeqs, deliveryWaits, recipientFacts,
    isGroupChat: isRoomChatSurface,
    memberProfiles: messageMemberProfiles,
    onReaction: handleReaction,
    readReceiptHandle,
    onQuote: handleQuote, onShowMessage: showMessage,
    onForward: handleForward,
    onDelete: handleDelete,
    onVisible: handleMessageVisible,
    onMentionVisible: mentionHead == null ? undefined : observeMention,
    memberProfileOpener: Object.keys(messageMemberProfiles).length > 0 ? messageProfile.mainOpener : undefined,
    // @@@5856 消息 ⋯ 菜单「开话题」→ 从这条消息开一条真的话题并换成主会话。
    // 悄悄话的守卫内联在 MessageBubble(`onOpenTopic && !msg.is_whisper`,按每条消息判、那边冻结
    // 没有注释位):话题名截自来源消息且对全线可见 ⇒ 拿悄悄话开就是公开它。判据见 chatAreaRoomSurface5856。
    // 话题里不再提供这一项(单层不嵌套),私聊同样可以开话题 —— 话题的来源是「一条已有消息」,
    // 不是「一个群」(product spec:必须有来源)。
    onOpenTopic: activeChat?.kind === 'topic' ? undefined : topicSurface.openTopicFromMessage,
    topicAnchors: topicSurface.anchorsByMessageId,
    onOpenTopicAnchor: openTopicChat,
    agentFloodNoticeMessageId: agentFlood.noticeMessageId,
    onAgentFloodUndone: agentFlood.reload,
    onOpenFile: openFilePreview, onMentionMember: setMentionToInsert,
    selectMode,
    selectedIds,
    onToggleSelect: toggleSelect,
    onEnterSelectMode: enterSelectMode,
  }), [
    chatListRows,
    flashMessageId,
    listedMessages,
    mobile,
    memberReadSeqs, deliveryWaits, recipientFacts,
    isRoomChatSurface,
    messageMemberProfiles,
    handleReaction,
    readReceiptHandle,
    handleQuote, showMessage,
    handleForward,
    handleDelete,
    handleMessageVisible, mentionHead, observeMention,
    messageProfile.mainOpener,
    activeChat?.kind, topicSurface.openTopicFromMessage, topicSurface.anchorsByMessageId,
    agentFlood.noticeMessageId, agentFlood.reload,
    openFilePreview,
    selectMode,
    selectedIds,
    toggleSelect,
    enterSelectMode,
  ])

  const emptyCaption = surfaceTab === 'chats'
    ? t('chatArea.empty.chats')
    : surfaceTab === 'contacts'
      ? t('chatArea.empty.contacts')
      : ''

  if (!activeChatId || !activeChat) { // #6158 别的 tab 上由 MainLayout 隐藏整面,❌ 在这里换成空态 —— 树留着,右栏/滚动才在
    return <ChatAreaEmpty caption={emptyCaption} />
  }

  // 块的页签条最后那枚之后的「+」(gugu-dev#181 第 ⑥ 步);页签本身由会话页的页签引擎画(chat-tabs)。
  const blockTabs = blockHost?.tabs && activeChatId ? createPortal(<TabBarAddMenu chatId={activeChatId} />, blockHost.tabs) : null
  const isTopic = activeChat.kind === 'topic'
  const sourceName = isTopic && sourceChat ? chatDisplayName(sourceChat, null) : null
  const headerActions = (
    <>
      <ChatHeaderActions
        isGroupChat={isGroupChat}
        isRoomChat={isRoomChatSurface}
        infoShown={tabs.infoShown}
        showHeaderMenu={showHeaderMenu}
        mobile={mobile}
        membersInMenu={mobile && !chrome && !blockHost}
        room={isRoomChatSurface ? {
          snapshot: groupCollabSnapshot,
          settings: groupSettings.settings,
          onReload: loadGroupCollab,
        } : undefined}
        moreButtonRef={moreButtonRef}
        onSearch={() => { if (activeChatId) searchInChat(activeChatId) }}
        onCreateAgent={mobile && isGroupChat ? () => requestGroupAgentCreation(activeChat.id) : undefined}
        onOpenFolder={handleOpenFolder}
        onOpenInfo={(page) => { if (activeChatId) openInfoTab(activeChatId, page) }}
        onCloseInfo={() => { if (activeChatId) closeInfoTab(activeChatId) }}
        onToggleHeaderMenu={() => setShowHeaderMenu((v) => !v)}
        onCloseHeaderMenu={() => setShowHeaderMenu(false)}
      />
    </>
  )

  // 群信息 / 会话信息(owner 10-26):成员、公告、设置合成一枚页签,和群文件夹同一套;从成员钮开就落在成员那一页。
  const infoPage = () => activeChat && activeChatId ? (
    <GroupRenameContext.Provider value={groupRename}><ChatSettingsPanel
      visible={surfaceVisible && tabs.infoShown}
      key={infoTabOf(activeChatId)?.info.at}
      initialPage={infoTabOf(activeChatId)?.info.page}
      activeChat={activeChat}
      messages={messages}
      onClose={() => closeInfoTab(activeChatId)}
      onSetNotificationLevel={(level) => setChatNotificationLevel(activeChat.id, level)}
      onTogglePinned={(pinned) => pinChat(activeChat.id, pinned)}
      memberProfiles={drawerMemberProfiles}
      currentUserId={user?.id ?? null}
      onOpenUserChat={onOpenUserChat}
      onWhisper={isRoomChatSurface ? (target) => setWhisperTarget({ userId: target.id, displayName: target.displayName }) : undefined}
      groupCollabSnapshot={groupCollabSnapshot}
      groupSettings={groupSettings}
      groupCollabError={groupCollabError}
      groupAgentStatuses={groupAgentStatuses}
      onReloadGroupCollab={loadGroupCollab}
      onLeaveGroup={() => leaveGroup(activeChat.id)}
      onDissolveGroup={() => deleteChat(activeChat.id, true)}
      mobile={mobile}
    /></GroupRenameContext.Provider>
  ) : null

  // 手机输入框上的话题条:群里是群的话题,话题里是来源线的话题(当前这条选中;选「群」= 回到群)。
  const roomId = isTopic ? activeChat.source_chat_id : activeChat.id
  const phoneRoomControls = mobile && roomId && (isTopic || viewAnchor({ kind: 'chat', chatId: activeChat.id, chatKind: activeChat.kind })) && !chrome && !blockHost ? <PhoneRoomComposerControls keepVisibleWhileEditing key={roomId} chatId={roomId} topics={topicSurface.topics} topicsReady={topicSurface.topicsReady} current={isTopic ? { chatId: activeChat.id, name: activeChat.name ?? '' } : null} onPick={topic => openTopicChat(topic?.chat_id ?? roomId)} members={drawerMemberProfiles} roster={{ ready: groupCollabSnapshot !== null, failed: groupCollabError !== null, retry: () => { void loadGroupCollab() } }} userId={user?.id ?? null} profileOpener={messageProfile.mainOpener} onOpenAgent={onOpenUserChat} /> : null

  return (
    <AgentCardMentionScope chatId={activeChat.id} candidates={composerGroupMembers}
      enabled={isRoomChatSurface && authStatus === 'authenticated' && surfaceVisible && tabs.chatUp && !selectMode && !groupCollabError && !whisperTarget && (!quoteText || (!!quoteText.source && !quoteText.source.is_whisper))}
      revealComposer={mobile && tabs.infoShown ? closeInfoTab : undefined} insert={setMentionToInsert}>
    <div ref={surfaceElement} data-chat-surface={activeChatId} data-phone-chat-surface={mobile || undefined} data-signed-phone-group={signedPhoneGroup || undefined} data-phone-picker-open={mobile && phonePickerOpen || undefined}
      style={{
        flex: 1,
        minWidth: 0,
        height: '100%',
        background: mobile ? 'var(--ta-panel-bg)' : 'var(--bg)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* 会话头共用 PaneHeader 尺寸和窗控留白，与正文同色，只用 divider 分隔。
          ChatBlockHead 把同一份标题和动作放进块头。 */}
      {blockHost && <ChatBlockHead key={activeChat.id} host={blockHost} chat={activeChat} name={shownActiveChatName} avatar={activeChatAvatar} isAgent={peerIdentity?.type === 'agent'} />}
      {blockTabs}
      {!chrome && !blockHost && <PaneHeader
        divider data-chat-area-header="" data-chat-context-id={activeChat.id} mobile={mobile} centered={mobile}
        style={{
          background: mobile ? 'transparent' : 'var(--bg)',
          // agent 单聊:小鸟比头栏高几像素,允许它探出头栏(见 tokens.css .gg-agent-header)。
          overflow: 'hidden',
        }}
        leading={mobile && onBack ? (
          <IconButton
            size="lg"
            aria-label={t('chatArea.backToList')}
            title={t('common.back')}
            onClick={onBack}
          >
            <PhoneChatChevronLeft />
          </IconButton>
        ) : null}
        title={<PhoneConversationHeading
          name={shownActiveChatName}
          topic={mobile && isTopic}
          centered={mobile}
          label={t('chatArea.conversationProfile')}
          onOpen={openConversationOrAgentSettings}
        />}
        subtitle={sourceName ? <span data-phone-header-source="">{sourceName}</span> : undefined}
        actions={headerActions}
      />}

      <div
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          display: 'flex',
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        {filePreview.beside(<ChatPaneContent chatId={activeChat.id} inPane={inBlock && !mobile} data-testid="session-chat-panel"
          onClickCapture={mobile && surfaceVisible ? onMessageAreaTap : undefined} className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col">
        {opener.overlay}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          {!mobile && <PinnedWidgetWindow key={activeChat.id} chatId={activeChat.id} />}
          {/* Pinned message banner */}
          {activeChat.pinned_message_id && (
            <div
          style={{
            background: 'var(--card)',
            borderBottom: '1px solid var(--border-color)',
            padding: '6px 14px',
            fontSize: 'var(--font-body)',
            color: 'var(--text-secondary)',
            flexShrink: 0,
            cursor: 'pointer',
          }}
        >
          {t('chatArea.pinnedMessage')}
        </div>
      )}

      {/* Message list —— 有行就画列表,与 loading 无关:加载中已有的行(盘缓存/乐观发送)照样可见,
          列表不会因为 loading 翻转被卸载重挂。骨架只在「在加载且一行都没有」时占位。 */}
      {mobile && surfaceVisible && isGroupChat && <PhoneGroupAgentCreation key={activeChat.id} chatId={activeChat.id} name={shownActiveChatName} />}

      {/* #7199 没读出来 ≠ 没聊过:读失败时说读不到 + 重试,❌ 往下落进首次对话欢迎页 / 「暂无消息」。 */}
      {messagesError && !(loadingMessages && chatListRows.length === 0) && (
        <MessageLoadFailure error={messagesError} inline={chatListRows.length > 0} newestId={messages.at(-1)?.id} onRetry={() => refreshMessages(activeChatId ?? undefined)} />
      )}

      {chatListRows.length === 0 && (loadingMessages || !messagesError) && (
        /* @@@2186 — 还在读(owner 11-23:❌ 骨架屏)或 agent 运行态(activeAgentActivity)且尚无消息:空态让位、保留空白 list 容器。这曾由
           rows 里的恒空 agentActivity 行隐式保证(它把 rows 撑成非空、让列表挂载),该行因零高刷
           console error 被移除后,契约收进这一个 rows===0 分支;不挂空 rows 的列表,
           首条消息落库 rows>0 时列表正常挂载。 */
        loadingMessages || activeAgentActivity ? (
          <div ref={emptyMessageViewport} data-testid={AUTOMATION_TEST_IDS.chatMessageList} role={loadingMessages ? 'status' : undefined} style={{ flex: 1, display: 'grid', placeItems: 'center', color: 'var(--text-secondary)', fontSize: 'var(--font-caption)' }}>{loadingMessages ? t('chatArea.loadingMessages') : null}</div>
        ) : (
          <div ref={emptyMessageViewport} style={mobile && isRoomChatSurface ? { flex: 1, display: 'grid', placeItems: 'center', padding: 16 } : { flex: 1, textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--font-body)', padding: '40px 0' }}>
            {mobile && isRoomChatSurface ? isGroupChat ? <PhoneGroupEmpty chatId={activeChat.id} /> : <PhoneMessagesEmpty /> : t('chatArea.noMessages')}
          </div>
        )
      )}

      {chatListRows.length > 0 && (
        <ChatMessageList
          resetKey={chatResetKey}
          listRef={listRef}
          scrollerRef={setScrollerRef}
          rows={chatListRows}
          rowProps={rowProps} footer={chrome?.typing}
          initialTopMostItemIndex={openLocation()}
          followTail={followTail} unreadAbove={unreadEntry ? { messageId: unreadEntry.locator.message_id, messageSeq: unreadEntry.locator.message_seq, count: unreadEntry.count, onSeen: unreadEntry.consume, onJump: () => void jumpToUnreadEntry(scrollerRef.current).catch(onHistoryError) } : null}
          onAtBottomChange={onAtBottomChange}
        />
      )}

      <ChatTailNotice window={messageWindow} onClick={pinToBottom} />

      {/* @@@1506 - Agent 运行状态：输入框上方的轻量浮动文字（owner #1506：无重白板，打字时也能瞥见）。群聊列出在跑的 agent（可点 → @mention）；
          单聊是运行中/思考中（流式正文仍留消息流）。运行条那一行是固定高的一行(群、agent 私聊才有),没有底,消息从它后面滚过;运行条出现、消失不改变布局。 */}
      <ChatBottomDock reserve={chatListRows.length === 0} inFlow={mobile && phonePickerOpen}
        mentionJump={showMentionJump && <MentionJump count={mentionAttention?.count ?? 0} mobile={mobile} onJump={mentionJump.jump} busy={mentionJump.busy} />}
        running={isRoomChatSurface && !chrome?.hideRunningStatus && groupRunTokens.length > 0} above={isRoomChatSurface && !chrome?.hideRunningStatus && <RunningBarSlot>
      {!chrome?.hideRunningStatus && (
        // @@@1696 群聊运行态：横排单行「运行 token」(流光动词) + cap +N。数据 = 在跑(transient)的 agent，
        // stateKey 由 presence recentActions 的最新 kind 派生，展示文案由 RunningTokenBar 翻译；
        // toolCount 近似用近 5 分钟 actions.length。onTokenClick 仍 @mention。
        <RunningTokenBar
          testId="group-agent-running-status"
          // @@@6357 悬浮 token = MessagePreview(它最近在做的事,不按 chat 过滤,#6573)。
          previewChatId={activeChatId}
          tokens={groupRunTokens}
          onTokenOpen={onOpenUserChat}
          onTokenClick={(id) => {
            const agent = groupCollabSnapshot?.agents.find((a) => a.id === id)
            if (agent) setMentionToInsert({ id: agent.id, name: identitiesById[agent.id]?.display_name ?? '' })
          }}
        />
      )}</RunningBarSlot>}>
      {/* #2115 — 普通 ACP 回合终态失败条（运行条同槽位;重试=CAS error→pending 重排原命令,详见 Slot）。 */}
      <AgentConversationNoticeSlot sessionpageNotices={null} failureExplained={false} chatId={activeChatId} threadRootId={threadScope.rootId} profiles={messageMemberProfiles} />
      {/* Input area — white card with rounded border floating in gray.
          @@@multi-select (#988) — 多选态用底部批量操作条替换输入框（同槽位 + 同 --bg 外壳）。 */}
      {selectMode && (
        // Desktop selection and editing use the same ACP slot frame; phone spacing stays local.
        <div className={mobile && blockHost ? `${sessionComposerDockBandClassName} pt-3` : undefined} style={{ background: mobile ? 'transparent' : undefined, padding: mobile ? (blockHost ? undefined : '8px 8px max(8px, env(safe-area-inset-bottom))') : 0, flexShrink: 0 }}>
          <div
            data-testid="message-select-bar"
            style={{ display: 'flex', flexWrap: mobile ? 'wrap' : undefined, alignItems: 'center', gap: 10, padding: '8px', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-surface)', background: 'var(--bg-secondary)' }}
          >
            <span style={{ flex: mobile ? '1 0 100%' : 1, fontSize: 'var(--font-body)', color: 'var(--text-secondary)', paddingLeft: 4 }}>{t('chatArea.selectedMessages', { count: selectedIds.size })}</span>
            <button
              onClick={exitSelectMode}
              style={{ height: mobile ? undefined : 30, minHeight: mobile ? 44 : undefined, flex: mobile ? '1 1 0' : undefined, minWidth: mobile ? 0 : undefined, padding: '0 14px', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-control)', background: 'var(--card)', color: 'var(--text-secondary)', fontSize: 'var(--font-body)', cursor: 'pointer' }}
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={handleBatchForward}
              disabled={selectedIds.size === 0}
              style={{ height: mobile ? undefined : 30, minHeight: mobile ? 44 : undefined, flex: mobile ? '1 1 0' : undefined, minWidth: mobile ? 0 : undefined, padding: '0 14px', border: 'none', borderRadius: 'var(--radius-control)', background: selectedIds.size > 0 ? 'var(--primary)' : 'var(--border-subtle)', color: 'var(--card)', fontSize: 'var(--font-body)', cursor: selectedIds.size > 0 ? 'pointer' : 'default' }}
            >
              {t('forward.title')}
            </button>
            <button
              onClick={handleBatchDelete}
              disabled={selectedIds.size === 0}
              style={{ height: mobile ? undefined : 30, minHeight: mobile ? 44 : undefined, flex: mobile ? '1 1 0' : undefined, minWidth: mobile ? 0 : undefined, padding: '0 14px', border: '1px solid var(--danger)', borderRadius: 'var(--radius-control)', background: 'var(--card)', color: 'var(--danger-fg)', fontSize: 'var(--font-body)', cursor: selectedIds.size > 0 ? 'pointer' : 'default', opacity: selectedIds.size > 0 ? 1 : 0.5 }}
            >
              {t('message.actions.delete')}
            </button>
          </div>
        </div>
      )}
      {/* 多选态只把输入框藏起来(和切走的面同一个 hidden),不卸载:卸载 = 编辑器拆掉再建,点「多选」/「取消」都卡一下。 */}
        <div data-chat-composer="" hidden={selectMode} className={mobile && blockHost ? `${sessionComposerDockBandClassName} pt-3` : undefined} style={{ padding: mobile ? (blockHost ? undefined : '8px var(--phone-composer-inline-pad, 16px) var(--phone-composer-bottom-pad, max(8px, env(safe-area-inset-bottom)))') : 0, flexShrink: 0 }}>
        {chrome?.composerHeader}{phoneRoomControls}
        <ChatMessageComposer
          signedPhoneGroup={signedPhoneGroup}
          mobileDismissRef={mobile ? dismissMobileComposer : undefined}
          onPhonePanelOpenChange={mobile ? setPhonePickerOpen : undefined}
          onSend={async (content, opts) => {
            await sendMessage(content, opts)
          }}
          placeholder={chrome?.placeholder} attachGlyph={chrome?.attachGlyph} attachMenu={chrome?.attachMenu}
          onSendAttachments={sendAttachments}
          quoteContent={quoteText}
          onQuoteConsumed={() => setQuoteText(null)}
          mentionToInsert={mentionToInsert}
          onMentionInserted={() => setMentionToInsert(null)}
          personalStickerShelf={authStatus === 'authenticated' && !!user && !user.identityPending}
          threadRootId={threadScope.rootId} chatId={activeChatId} hidden={!surfaceVisible || selectMode} entryActive={navigationTarget && surfaceVisible && tabs.chatUp}
          isGroupChat={isRoomChatSurface}
          groupMembers={composerGroupMembers} groupAgents={groupCollabSnapshot?.agents ?? null} currentUserId={user?.id ?? null} agentStatuses={groupAgentStatuses} messages={messages}
          whisperTarget={whisperTarget}
          onExitWhisper={() => setWhisperTarget(null)}
        />
      </div>
      </ChatBottomDock>


        </div>
        </ChatPaneContent>)}

        {inTabs(infoPage)}
      </div>
      <MessageMemberProfileLayer
        card={messageProfile.card}
        memberProfiles={messageMemberProfiles}
        authorityRevision={authorityRevision}
        chatId={activeChatId}
        currentUserId={user?.id ?? null}
        isRoomChat={isRoomChatSurface}
        groupEditControlsFor={messageListenEditControlsFor}
        onOpenUserChat={onOpenUserChat}
        onWhisper={(target) => setWhisperTarget({ userId: target.id, displayName: target.displayName })}
      />
      <ReadReceiptPopover handle={readReceiptHandle} receiptOf={receiptOf} testId="message-read-receipt-panel" />
      {forwardMessages.length > 0 && activeChatId ? (
        <LiveForwardMessageDialog
          messages={forwardMessages}
          // 被转发的消息知道自己从哪条 chat 来:排掉的是它自己那条线。
          sourceChatId={forwardMessages[0]?.chat_id ?? activeChatId}
          onForward={handleForwardTo}
          onClose={() => setForwardMessages([])}
        />
      ) : null}
    </div>
    </AgentCardMentionScope>
  )
}
