import { markdownPlainText, type PreviewLinkName } from '@/lib/markdownPlainText'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { memo, useEffect, useRef, type KeyboardEventHandler, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BellOff, PanelLeft } from '@/lib/icons'
import { GroupAgentDetail, OtherGroups } from './GroupAgentRow'
import type { GroupAgentRow } from './groupAgentRows'
import { ListRow } from '../../ui/ListRow'
import { useAuth } from '../../../store/auth'
import { previewLinkName } from '../composerLinkNamesModel'
import { useChatStore, useChatStoreReader, useChatStoreSelect } from '../../../store/chatContext'
import { ChatRowContextMenu } from '../ChatRowContextMenu'
import { useNearViewport } from '../useNearViewport'
import { warmRowAuthority } from '../useGroupChatSettings'
import { chatPreviewText } from '../../../lib/systemNoticeText'
import { supportNoticeTitle, useSupport } from '@/features/support/supportContext'
import { formatCalendarDay } from '@/i18n/format'
import { Avatar, AVATAR_PX } from '../../Avatar'
import { chatLineNews } from '@/lib/chatLineUnread'
import { AvatarUnread } from '../../AvatarUnread'
import { ONE_LIST_AVATAR_PX } from '../../../lib/sidebarOneList'
import type { SidebarJoin } from '../../../lib/sidebarJoinedGroups'
import { useLongPress } from '../../../hooks/useLongPress'
import { useRowContextMenu } from '../../../hooks/useRowContextMenu'
import { AgentHostStaleBadge } from '../../AgentHostStaleBadge'
import { chatActivityAt, chatDisplayName, isRoomChat } from '@gugu/core/shared/ui/chatModels'
import type { AgentDisplayStatus, ChatItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { useConversationPeer } from '@/lib/messages/conversationPeer'
import { SelectionCheckbox } from '../../contacts/ContactSearch'

// ── Chat row ───────────────────────────────────────────────────

const preventMenu = (event: { preventDefault: () => void }) => event.preventDefault()

/** The tick circle before the avatar while conversations are being selected. */
function SelectableLeading({ picked, children }: { picked: boolean | undefined; children: ReactNode }) {
  if (picked === undefined) return children
  return <span className="gg-batch-row-leading"><SelectionCheckbox checked={picked} />{children}</span>
}

// F05/F06: the draft starts the phone menu at the row inset, not the touch point.
const PHONE_ROW_MENU_LEFT = 57

/** 一列会话行共用的那一份动作:身份不随列表重渲染而换,行(memo)才认得出「我这一行没变」。 */
export interface ChatRowActions {
  /** `beside`: a Ctrl/Cmd-click: opens beside what the screen view shows, as a sidebar or topic row's does (desktop sidebar only). */
  activate: (chat: ChatItem, beside?: boolean) => void
  /**
   * The row menu's 在新窗口打开 — an agent of mine opens as its task's. Only in the desktop sidebar (absent elsewhere,
   * where there are no windows). ❌ A double-click: people set it off by accident (owner 12-30).
   */
  openInWindow?: (chat: ChatItem) => void
  pin: (chat: ChatItem) => void
  /** #2548 取消固定到左侧栏: the pinned session of an agent pinned to the one list. */
  unpinFromSidebar: (sessionId: string) => void
  setNotificationLevel: (chatId: string, level: NotificationLevel) => void
  remove: (chatId: string) => void
  /** 多选: start selecting with this conversation, then tick and untick rows. */
  select: (chatId: string) => void
  toggle: (chatId: string) => void
  focus: (chatId: string) => void
  keyDown: (event: Parameters<KeyboardEventHandler<HTMLDivElement>>[0], chat: ChatItem) => void
}

interface ChatRowProps {
  chat: ChatItem
  /** 这一行叫到你的数(chatLineCalls,话题并进来源行);其余新消息是头像右上的小灰点(chatLineNews)。 */
  unreadCount: number
  latestCall?: ChatItem['latest_call']
  /** #2548 the desktop one list's layout: the bigger avatar, no time. */
  oneList?: boolean
  agentStatus?: AgentDisplayStatus
  isActive: boolean
  draft?: string
  // @@@1787 移动触控放大(对齐 ContactsPanel.ContactRow 的 mobile 规格)
  mobile?: boolean
  tabIndex: number
  actions: ChatRowActions
  /** 侧栏那一份:这一行是拼在一屏的某一组的框的哪一段(只有一行、或没有话题子行时框画在这一行上)。 */
  joinPos?: SidebarJoin['pos']
  joinOnScreen?: boolean
  /** #2548 this agent is pinned to the one list (固定到左侧栏): where it lives, said before its preview. */
  groupAgent?: GroupAgentRow
  pinnedHome?: string
  /** …and the pinned session, which its menu unpins. */
  pinnedSessionId?: string
  /** While conversations are being selected: whether this one is. Absent otherwise. */
  picked?: boolean
}

// @@@chat-row-memo - 一条消息只重画它那一行:props 只有这一行自己的数据(store 里没变的会话行是同一个对象,
// 见 applyFetchedChatList 的结构共享) + 一份稳定的动作。❌ 每次渲染新建的闭包 / 对象 props —— 那会让一次更新重画整列。
export const ChatRow = memo(function ChatRow({ chat, unreadCount, latestCall, oneList = false, agentStatus, isActive, draft, mobile = false, tabIndex, actions, joinPos, joinOnScreen, groupAgent, pinnedHome, pinnedSessionId, picked }: ChatRowProps) {
  const picking = picked !== undefined
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const account = useAuth().user?.id, getStore = useChatStoreReader()
  const resolveLink: PreviewLinkName = link => previewLinkName(account, getStore, link)
  const menu = useRowContextMenu()
  const element = useRef<HTMLDivElement>(null)
  const startRead = useRef<(() => void) | undefined>(undefined)
  const unread = !picking && !pinnedHome && chat.kind === 'group' && chat.first_unread?.message_id
  // Phone lists mount every row. Warm only the visible unread groups' local cursors, never their network reads.
  const prepare = useChatStoreSelect(store => store.conversations.prepareUnread)
  const visible = useNearViewport(element, !!prepare && !!unread, '0px', true)
  useEffect(() => {
    if (visible && unread) startRead.current = prepare?.(chat.id)
    return () => { startRead.current = undefined }
  }, [chat.id, unread, visible, prepare])
  const longPress = useLongPress(at => { if (mobile && !picking) menu.openMenu(at) })
  const { identity: peerIdentity, isAgent: isAgentChat } = useConversationPeer(chat, identitiesById)
  // @@@5856 这四处判的都是「这是不是一个**场所**」(有自己的名字/头像/成员),不是「是不是群」。
  // 写 kind === 'group' 的后果:话题落进私聊分支 → peer_user_id 为 null → resolveOrLoud 在正式包
  // 返回空串 ⇒ 会话列表里话题是**一行没有名字的空行**,还每渲染一次刷一条 console.error。
  const isRoom = isRoomChat(chat.kind)
  const peerName = isRoom ? '' : resolveOrLoud(peerIdentity?.display_name, `chat-list peer ${chat.peer_user_id ?? 'missing'} for chat ${chat.id}`)
  const displayName = chatDisplayName(chat, peerName)
  const shownName = useShownAgentName({ name: displayName, createdAt: isAgentChat ? peerIdentity?.created_at ?? undefined : undefined })
  const preview = supportNoticeTitle(chat, useSupport()) || chatPreviewText(chat, latestCall, resolveLink) || (!latestCall && !isRoom && !chat.last_message_at && peerIdentity?.type === 'human' ? t('chatPreview.empty') : '')
  const newsDot = !!groupAgent?.unread || chatLineNews(chat, unreadCount)
  const faceSize = mobile || oneList ? ONE_LIST_AVATAR_PX : AVATAR_PX.sm
  // The phone pushes a separate page. Keep the current chat for navigation, not a persistent row tint.

  return (
    <>
      <ListRow
        ref={element}
        data-chat-id={chat.id}
        data-chat-row={chat.id}
        data-chat-kind={chat.kind}
        data-join={joinPos}
        data-join-on={joinOnScreen || undefined}
        data-unread-message-id={chat.first_unread?.message_id ?? undefined}
        selected={picking ? picked : isActive && !mobile}
        pinned={chat.is_pinned}
        emphasis={unreadCount > 0 || newsDot}
        mobile={mobile}
        role="option"
        aria-selected={picking ? picked : isActive}
        // The menu lies over the rows: the one it is about stays tinted while it is open.
        data-popup-open={menu.menuPos ? '' : undefined}
        tabIndex={tabIndex}
        onClick={(event) => picking ? actions.toggle(chat.id) : actions.activate(chat, event.metaKey || event.ctrlKey)}
        onFocus={() => actions.focus(chat.id)}
        onKeyDown={(event) => { if (event.target === event.currentTarget) actions.keyDown(event, chat) }}
        onContextMenu={picking ? (mobile ? preventMenu : undefined) : menu.onContextMenu} onPointerEnter={chat.kind === 'group' ? () => warmRowAuthority(chat.id) : undefined}
        {...(mobile && !picking ? longPress : {})}
        onClickCapture={event => {
          if (mobile && !picking) longPress.onClickCapture(event)
          if (unread && !event.defaultPrevented) startRead.current?.()
          startRead.current = undefined
        }}
        leading={
          // Avatar — agent status lives in the corner badge (AvatarStatusBadge); the old
          // top-right dot was consolidated into it (#793 follow-up).
          <SelectableLeading picked={picked}>
            <AvatarUnread calls={unreadCount} news={newsDot} marked={chat.marked_unread} latest={latestCall}>
              <Avatar
                name={shownName}
                avatarUrl={isRoom ? chat.avatar : peerIdentity?.avatar}
                seed={isRoom ? chat.id : chat.peer_user_id ?? undefined}
                size={faceSize}
                isAgent={isAgentChat}
                agentStatus={isAgentChat ? agentStatus : undefined}
                variant={isRoom ? 'group' : 'default'}
              />
            </AvatarUnread>
          </SelectableLeading>
        }
        title={
          <>
            {isAgentChat && chat.peer_user_id && <AgentHostStaleBadge agentUserId={chat.peer_user_id} size={13} />}
            {shownName}
          </>
        }
        accessory={groupAgent ? <OtherGroups agent={groupAgent} /> : mobile && chat.is_muted ? <BellOff size={14} aria-label={t('chatList.muted')} /> : undefined}
        // 界面减法 #66: the one list shows no time; a row pinned to it keeps the menu item's sidebar glyph.
        meta={pinnedSessionId !== undefined ? <PanelLeft size={13} strokeWidth={1.8} aria-hidden="true" /> : oneList ? undefined : formatCalendarDay(chatActivityAt(chat))}
        subtitle={
          groupAgent ? <GroupAgentDetail agent={groupAgent} /> : draft ? (
            <>
              {pinnedHome !== undefined && `${pinnedHome} · `}
              <span style={{ color: 'var(--color-draft)' }}>{t('chatList.draft')}</span>
              {' '}{markdownPlainText(draft, { resolveLink, chatId: chat.id })}
            </>
          ) : pinnedHome !== undefined ? [pinnedHome, preview].filter(Boolean).join(' · ') : preview
        }
        // owner 10-28:agent 行不再标它在哪台机器上(「本机」/ 设备名);机器只在悬停卡与对话标题栏里说。未读在头像右上(AvatarUnread)。
        trailing={!mobile && chat.is_muted ? (
          <span className="gg-chat-row-muted" aria-label={t('chatList.muted')} title={t('chatList.muted')} style={{ color: 'var(--faint-fg)' }}>
            <BellOff size={13} strokeWidth={1.8} aria-hidden="true" />
          </span>
        ) : undefined}
      />

      {/* Context menu — portalled to body */}
      {menu.menuPos && (
        <ChatRowContextMenu
          x={mobile ? PHONE_ROW_MENU_LEFT : menu.menuPos.x}
          y={menu.menuPos.y}
          chat={chat}
          mobile={mobile}
          onClose={menu.closeMenu}
          onPin={() => actions.pin(chat)}
          onUnpinFromSidebar={pinnedSessionId === undefined ? undefined : () => actions.unpinFromSidebar(pinnedSessionId)}
          onSetNotificationLevel={(level) => actions.setNotificationLevel(chat.id, level)}
          onHide={() => actions.remove(chat.id)}
          onSelect={() => actions.select(chat.id)}
          onOpenInWindow={actions.openInWindow ? () => actions.openInWindow!(chat) : undefined}
        />
      )}
    </>
  )
})
