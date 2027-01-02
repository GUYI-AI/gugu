import { unknownMemberName } from '@/lib/memberFallbackName'
import { quoteAnchor, watchQuoteMarks } from './quoteMarks'
import { useChatStoreSelect } from '@/store/chatContext'
import { EyeOff } from '@/lib/icons'
import { reportMessageAction } from '../safety/reportRequest'
import { notifyCopied } from '@/lib/copyFeedback'
import { reportUnreadableMessage } from '@/lib/messages/unreadableMessage'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { MESSAGE_BUBBLE_LAYOUT as layout } from '@gugu/core/shared/ui/messageBubbleLayout'
import { memo, useLayoutEffect, useEffect, useRef, useState } from 'react'
import type { ReadReceiptHandle } from '@/hooks/useReadReceiptPanel'
import { Popover } from '../ui/Popover'
import { useTranslation } from 'react-i18next'
import { useToast } from '../toastContext'
import { GroupAvatarSlot } from './StickyGroupAvatar'
import { MessageSenderAvatar } from './MessageSenderAvatar'
import { platform } from '../../platform'
import { useAuth } from '../../store/auth'
import { useLongPress } from '../../hooks/useLongPress'
import { UI_EVENTS } from '../../lib/uiEvents'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { MessageMetaRow } from './MessageMetaRow'
import { menuCopy, messageWords, useMentionRender } from './useMentionRender'
import { parseVoiceAttachmentContent } from '@gugu/core/shared/ui/voiceAttachmentModels'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem, MessageSendState } from '@gugu/core/shared/types/chat'
import { MemberProfileAvatarButton } from '../MemberProfileAvatarButton'
import type { MemberProfileCardModel } from '../MemberProfileCard'
import { memberShownName, type MemberProfileOpener } from '../memberProfileModels'
import { readReceiptLabel } from './chatPresentation'
import { MessageDeliveryNotice, MessageSendStatus } from './MessageSendStatus'
import { useMessageAlbum } from './MessageAlbumContext'
import { chatMenuFile, messageFileActions, useMessageFileHandlers, firstPictureCopy } from './messageFileActions'
import { dropPressSelection, menuAbout, policyActions, messageMenuTarget, pressedSelection, type MessageMenuTarget, type PressedSelection } from './messageMenuTarget'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { messageExpression } from './messageStickerPresentation'
import { buildBubbleStyle, messageStatusSlot, usePhoneTextBubble } from './messageBubbleStyle'
import { MessageBody } from './MessageBody'
import { citesReply, selectionActions, type QuoteSelection } from './messageQuoteContent'
import { openCommentLine } from '@renderer/features/sessions/annotations/selection-line'
import { MessageQuote } from './MessageQuote'
import { parseComposerCard } from '@gugu/core/shared/ui/agentCardModels'
import { supportNotice } from '@/features/support/customerSupport'
import { useSupport } from '@/features/support/supportContext'
import { MessageActionRow } from './MessageActionBar'
import { DeferredEmojiQuickPicker } from './messageActionModules'
import { MsgMoreMenu } from './MsgMoreMenu'
import { PhoneTextSelection } from './PhoneTextSelection'
import { bubbleMenuGestures, usePhoneMessageMenu } from './phoneMessageMenuState'
import { canSourceTopic } from './topicAnchorModels' // @@@5856 与顶栏那颗按钮共用同一个判据,❌ 不再写第二份
import { SystemMessageNotice } from './SystemMessageNotice'
import { messageTimestamp } from './messageTimestamp'
import { BubbleSender, BubbleTime, ReadReceiptRing } from './MessageBubbleChrome'
import { ReactionBar } from './ReactionBar'
import { AgentReplyFailureBody } from './AgentReplyFailure'
import { replyFailureReason } from '@gugu/core/shared/replyFailure'
import { closingAfter, messageLinkActions, senderFilePlace } from './messageLink'
// Sending/failed state and its retry/discard menu live in MessageSendStatus.

interface BubbleProps {
  msg: MessageItem
  onReaction: (messageId: string, emoji: string) => void
  // #1163 perf — 由父层(MessageListRow / thread map)按本消息预算好的发送/已读态(primitive 字符串)。
  // 旧版直接收整个 `memberReadSeqs` map 自己 derive：任一成员已读回执到达就换 map 引用 → 破 memo →
  // 全群可视气泡重渲。上移计算后，只有本消息状态真翻转时该 prop 才变，气泡才重渲。
  sendState?: MessageSendState; /** Comma-joined agent ids: a primitive keeps this row's memo. */ undeliveredTo?: string;
  // @@@1345 已读回执做成进度圆环(替文字)：父层预算好的「已读数 / 收件总数」两个 primitive(memo 安全——
  // 传整个 memberReadSeqs map 会破 memo)。环填充比例=read/total；点击展开「谁已读/谁未读」名单(readReceiptHandle)。
  // total===1 → 私聊(满环=已读/空环=未读)；total>1 → 群聊(部分填充)。仅本人已发(非撤回/非发送中)显示。
  readReceiptRead?: number
  readReceiptTotal?: number
  // @@@1313 点开已读名单（谁读谁没读）：环是父层（持 roster+profiles）那张名单浮层的 Trigger，稳定 handle，避免把 reader 列表作对象 prop 传进破 memo。
  readReceiptHandle?: ReadReceiptHandle
  onQuote: (msg: MessageItem, selection?: QuoteSelection) => void; onShowMessage?: (id: string) => void
  onForward: (msg: MessageItem) => void
  onDelete: (messageId: string) => void
  isAgent?: boolean; hideAvatar?: boolean; streaming?: boolean // Live IM text shares the settled bubble's layout.
  memberProfile?: MemberProfileCardModel | null
  /** 头像是这一栏资料卡的 Trigger(再点同一个头像就关)。 */
  memberProfileOpener?: MemberProfileOpener
  compactMobile?: boolean
  // @@@1484 是否群聊(group/channel)。仅群聊在 received 气泡上方显发送者名;DM/ai 1:1 头部已知对方,显名冗余。
  isGroup?: boolean
  // @@@5856 提供则「开话题」菜单项可用 → 从本消息开一条话题(product spec:必须有来源)。
  // 话题里的消息不传(单层不嵌套守卫)。
  onOpenTopic?: (messageId: string) => void; onOpenTopicAnchor?: (topicChatId: string) => void
  onOpenFile?: (meta: import('@gugu/core/shared/ui/attachmentModels').ParsedAttachment, message?: MessageItem) => void
  // @@@whisper (#820) — memberProfiles map 用于 whisper 标签显示收件人名字。
  memberProfiles?: Record<string, MemberProfileCardModel>
  // @@@multi-select (#988) — 提供则 More 菜单「多选」项可用 → 进入多选模式并预选本消息。
  // 多选态的勾选框/选中底色/行点击在 MessageListRow 包裹层处理（pointer-events:none 禁用本气泡交互）。
  onEnterSelectMode?: (msg: MessageItem) => void
  // 连续消息合组（父层按「同发送者 + 无时间分隔线切断」判定）：true 时气泡里不再写名字、收紧行距；
  // 头像位置用等宽 spacer 占住，保证组内气泡与组首对齐。
  groupedWithPrev?: boolean
  groupedWithNext?: boolean // 下一条也属于这一组 ⇒ 头像不画在这里,画在组尾(Telegram 式,见 GroupAvatarSlot)
  showReplyQuote?: boolean
  // 气泡右下角不写时间(流式预览:回合还没落成一条消息)。
  hideTime?: boolean
  // 父层对每条本人消息都传 true（#2098 逐条已读：主列/话题视图均 showReadReceipt={is_mine}）→ 各自挂环；
  // 是否真渲染由气泡内门（is_mine + !retracted + 非 sending/failed + 有收件人）逐条决定；read=0 挂空环 = 已发出未读(#5649)。
  showReadReceipt?: boolean
}

const ABOUT_MESSAGE: MessageMenuTarget = { kind: 'message' }

export const MessageBubble = memo(function MessageBubble({
  msg,
  onReaction,
  sendState, undeliveredTo,
  readReceiptRead,
  readReceiptTotal,
  readReceiptHandle,
  onQuote, onShowMessage,
  onForward,
  onDelete,
  isAgent = false, hideAvatar = false, streaming = false,
  memberProfile = null,
  memberProfileOpener,
  compactMobile = false,
  isGroup = false,
  onOpenTopic, onOpenTopicAnchor,
  onOpenFile,
  memberProfiles,
  onEnterSelectMode,
  groupedWithPrev = false, groupedWithNext = false, showReplyQuote = true,
  hideTime = false,
  showReadReceipt = true,
}: BubbleProps) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const album = useMessageAlbum(msg.id) // #2581 a send of several files is one message
  const handleCopyText = async (content: string) => {
    try {
      await platform.writeClipboardText(content)
      notifyCopied(t('message.copied'))
    } catch (error) {
      toast(t('actions.copyFailed', { ns: 'common' }), 'error', safeFailureLine(String((error as Error)?.message ?? error)))
    }
  }
  const [showMenu, setShowMenu] = useState(false)
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 })
  const phone = usePhoneMessageMenu(compactMobile && showMenu)
  const [showMoreMenu, setShowMoreMenu] = useState(false)
  const [showEmojiPicker, setShowEmojiPicker] = useState(false)
  const { bubbleRef, fitPhoneText } = usePhoneTextBubble(compactMobile, msg)
  const passages = useChatStoreSelect(state => {
    const items = state.draftQuotes[msg.chat_id]?.passages
    return items?.some(item => item.anchor.itemId === msg.id) ? items : undefined
  })
  useLayoutEffect(() => {
    const bubble = bubbleRef.current
    const row = bubble?.closest<HTMLElement>('[data-message-bubble-column]')
    if (!passages || !row || !bubble || compactMobile || msg.retracted_at || msg.unreadable) return
    return watchQuoteMarks(bubble, bubble, row, passages, msg.id)
  }, [passages, bubbleRef, compactMobile, msg.id, msg.retracted_at, msg.unreadable])
  const quoteWords = (words: string, range: Range | null) => {
    const bubble = bubbleRef.current!
    const anchor = range && quoteAnchor(bubble, msg.id, range)
    onQuote({ ...msg, content: words }, { originalContent: msg.content, ...(anchor ? { anchor } : {}) })
    bubble.ownerDocument.getSelection()?.removeAllRanges()
  }
  // @@@menu-target: what the press was on and what was selected before it; the menu that opens is about one of them.
  const press = useRef<{ target: EventTarget | null; before: PressedSelection } | null>(null)
  const [menuTarget, setMenuTarget] = useState<MessageMenuTarget>(ABOUT_MESSAGE)
  const commentOn = (at: Range | Element | DOMRect, text: string) => {
    const bubble = bubbleRef.current!
    openCommentLine({ kind: 'chat', chatId: msg.chat_id }, at, bubble.closest<HTMLElement>('[data-unread-stream-surface]') ?? bubble, {
      kind: 'message', messageId: msg.id, authorId: msg.sender_user_id ?? null, authorName: avatarName.trim() || unknownMemberName(), text,
      source: { kind: 'chat', chatId: msg.chat_id, messageId: msg.id }, ...(msg.is_whisper ? { audience: { is_whisper: true, sender_user_id: msg.sender_user_id, to_user_ids: msg.to_user_ids } } : {}),
    })
  }
  const { user } = useAuth()
  const mediaAttachment = msg.content_type === 'attachment' && !msg.unreadable && !parseVoiceAttachmentContent(msg.content)
    ? parseAttachmentContent(msg.content, msg)
    : null
  useEffect(() => {
    if (!showMenu && !showMoreMenu && !showEmojiPicker) return
    const closeFromSharedEvent = () => {
      setShowMenu(false)
      setShowMoreMenu(false)
      setShowEmojiPicker(false)
    }
    // Base UI owns outside-press dismissal; the custom event closes sibling menus before opening.
    document.addEventListener(UI_EVENTS.closeContextMenus, closeFromSharedEvent as EventListener)
    return () => {
      document.removeEventListener(UI_EVENTS.closeContextMenus, closeFromSharedEvent as EventListener)
    }
  }, [showMenu, showMoreMenu, showEmojiPicker])
  // Words a person can pick: a text message's, or a picture's caption under it. One menu for both (复制 · 引用 · 评论).
  const { addressed, hasWords, quotedReply, said, stored } = messageWords(msg, album)
  const fileHandlers = useMessageFileHandlers()
  const messageActions = (close: () => void, target: MessageMenuTarget) => {
    const { about: fileAbout, copyAttachment, ...fileActions } = mediaAttachment && target.kind === 'file'
      ? messageFileActions(chatMenuFile(album ?? [msg], target.file, streaming), { hasWords, mobile: compactMobile, group: isGroup, close, ...fileHandlers }) : {}
    const about = menuAbout(target, fileAbout, compactMobile || !hasWords)
    const words = target.kind === 'selection' ? target.text : ''
    return {
      ...policyActions(msg, user?.id, about === 'message' || (!album && target.kind === 'file'), close),
      isRetracted: !!msg.retracted_at, content: stored, hasHoverBar: !compactMobile, about, onClose: close,
      onReply: () => { onQuote(msg); close() },
      onReact: (emoji: string) => { onReaction(msg.id, emoji); close() },
      ...(about === 'selection' && target.kind === 'selection' ? selectionActions(words, target.at, () => quoteWords(words, target.at), commentOn, close) : {}),
      onCopy: menuCopy(about, said, words, { picture: copyAttachment,
        ownPicture: () => mediaAttachment ? firstPictureCopy(album ?? [msg], streaming, { hasWords, mobile: compactMobile, group: isGroup, close, ...fileHandlers }, t('message.copiedFirstImage')) : undefined,
        paste: (content) => { void handleCopyText(content); close() } }),
      onSelectText: compactMobile && hasWords && phone.source ? () => { phone.setSelecting(true); close() } : undefined,
      ...messageLinkActions(target.kind === 'link' ? target.link : null, () => senderFilePlace(msg.sender_user_id), (text) => void handleCopyText(text), closingAfter(close)),
      onForward: () => { onForward(msg); close() },
      star: msg.seq > 0 ? msg : undefined,
      ...fileActions,
      onDelete: () => { onDelete(msg.id); close() },
      onSelect: onEnterSelectMode ? () => { onEnterSelectMode(msg); close() } : undefined,
      onReport: reportMessageAction(msg, avatarName, close),
      onOpenTopic: onOpenTopic && canSourceTopic(msg) ? () => { onOpenTopic(msg.id); close() } : undefined,
    }
  }

  const openMenuAt = (x: number, y: number) => {
    // A menu with no press before it (the keyboard's) is about what is selected now. The press stays: Android opens a hold's
    // menu twice (its own contextmenu and the hold), and both are about what was pressed.
    const bubble = bubbleRef.current!, pressed = press.current ?? { target: null, before: pressedSelection(bubble) }
    const target = messageMenuTarget(pressed.target, pressed.before) ?? ABOUT_MESSAGE
    if (compactMobile) phone.captureAt(bubble, x, y)
    else dropPressSelection(bubble, target)
    setMenuTarget(target)
    document.dispatchEvent(new CustomEvent(UI_EVENTS.closeContextMenus))
    setMenuPos({ x, y })
    setShowMenu(true)
  }

  // 工具条的 ⋯ / 🙂 是各自浮层的 Trigger:开关由 Base UI 判(再点同一颗钮 = 关),这里只在打开前收好选区、关掉别处的菜单。
  const setMoreMenuOpen = (open: boolean) => {
    if (open) {
      setMenuTarget(messageMenuTarget(null, pressedSelection(bubbleRef.current!)) ?? ABOUT_MESSAGE)
      document.dispatchEvent(new CustomEvent(UI_EVENTS.closeContextMenus))
    }
    setShowMoreMenu(open)
  }

  const setEmojiPickerOpen = (open: boolean) => {
    if (open) document.dispatchEvent(new CustomEvent(UI_EVENTS.closeContextMenus))
    setShowEmojiPicker(open)
  }

  // @@@mobile-message-menu - Android users need the same message menu without a desktop right-click.
  const longPress = useLongPress(({ x, y }) => openMenuAt(x, y))

  const isRetracted = !!msg.retracted_at
  // A retracted message and one whose row could not be read both say so in place of their body.
  const placeholder = isRetracted ? t('message.retracted') : msg.unreadable ? t('message.unreadable') : null

  // @@@whisper (#820) — resolve recipient name for whisper label (my side shows name, their side generic)
  const whisperRecipientName = msg.is_whisper && msg.is_mine && msg.to_user_ids?.[0]
    ? (memberProfiles?.[msg.to_user_ids[0]] ? memberShownName(memberProfiles[msg.to_user_ids[0]]) : null)
    : null

  const mentionRender = useMentionRender(addressed, isGroup, memberProfiles, addressed.is_mine ? undefined : user?.id)
  useEffect(() => { reportUnreadableMessage(msg) }, [msg])

  // gugu-dev#181 Agent 卡 自己就是一个面,❌ 再套一层气泡。
  // A pending new-agent card (@@@pending-agent-card) is laid out as the card the host's row will be, ❌ a text bubble.
  const notice = supportNotice(useSupport(), msg)
  const card = notice ?? (msg.content_type === 'card' && !msg.unreadable ? msg.local_agent_card || parseComposerCard(msg.content) : null)
  const { emoji, sticker, bubbleless } = messageExpression(msg, mediaAttachment, !!album, streaming)
  const bubbleStyle = card ? { maxWidth: 'calc(100cqw - var(--gg-msg-actions-w, 0px))' } : buildBubbleStyle(msg.is_mine, !!msg.is_whisper, compactMobile, groupedWithPrev, bubbleless)

  const avatarIsAgent = memberProfile?.peerControls?.showAgent ?? (memberProfile?.type === 'agent' || (!msg.is_mine && isAgent))
  const senderIdentity = useAvatarIdentity(avatarIsAgent ? msg.sender_user_id ?? '' : '')
  const avatarName = useShownAgentName({ name: memberProfile?.displayName ?? msg.via_webhook_name ?? '', createdAt: avatarIsAgent ? senderIdentity?.created_at ?? undefined : undefined })
  // A whisper I am neither in nor sent reached me as the owner of an agent in it: it names both sides (only its sender
  // while the recipient's profile is not known).
  const whisperBetween = msg.is_whisper && !msg.is_mine && !!user && !msg.to_user_ids?.includes(user.id)
    ? { from: memberShownName({ displayName: avatarName, alias: memberProfile?.alias }), to: memberProfiles?.[msg.to_user_ids?.[0] ?? ''] ? memberShownName(memberProfiles[msg.to_user_ids![0]]) : '' }
    : null
  // Sender avatars use the canonical sender URL and existing status badge.
  const avatar = <MessageSenderAvatar senderUserId={msg.sender_user_id} webhook={!!msg.via_webhook} name={avatarName} avatarUrl={memberProfile?.avatar ?? null} seed={msg.is_mine ? user?.id : (msg.sender_user_id ?? undefined)} size="sm" isAgent={avatarIsAgent} agentStatus={avatarIsAgent ? memberProfile?.agentStatus : undefined} />
  const profile = memberProfile && memberProfile.peerControls?.openProfile !== false && memberProfileOpener ? { handle: memberProfileOpener.handle, payload: { member: memberProfile, preferredSide: msg.is_mine ? 'left' as const : 'right' as const } } : null

  const failure = replyFailureReason(msg)
  if (msg.content_type === 'system' && !failure && !msg.unreadable) return <SystemMessageNotice message={msg} onOpenTopic={onOpenTopicAnchor} />
  const phoneFailed = compactMobile && msg.is_mine && !msg.retracted_at && sendState === 'failed'
  const showSender = (isGroup || !!msg.via_webhook) && !msg.is_mine && !groupedWithPrev && !card && !!avatarName
  // 时间在气泡右下角:正文是文字 ⇒ 和最后一行同一行;引用回复、附件、小组件 ⇒ 单独占最后一行。Agent 卡 自己绘制时间。
  const timeInline = !!failure || !!placeholder || (msg.content_type === 'text' && !emoji && !quotedReply)
  const timestamp = messageTimestamp(msg, streaming)
  // A reply that is itself retracted or unreadable shows no quote: its placeholder stands alone (owner to decide).
  const replyQuote = msg.reply_to_message_id && showReplyQuote && !placeholder && !citesReply(msg) ? <MessageQuote msg={msg} quoterIsAgent={avatarIsAgent} memberProfiles={memberProfiles} onShowMessage={onShowMessage} /> : null
  return (
    <div
      data-kbd-scope=""
      style={{
        display: 'flex',
        flexDirection: msg.is_mine ? 'row-reverse' : 'row',
        alignItems: 'flex-start',
        gap: compactMobile ? layout.avatarGap.phone : layout.avatarGap.desktop,
        // @@@msg-air - 行间留白加大 + 头像与气泡间距加大，求轻量呼吸感。
        // 合组的后续消息收紧上下距（桌面组内 1px、组间 5px；手机只留上边距，组内 4、组间 12），气泡簇视觉上归属同一发言。
        padding: compactMobile ? `${groupedWithPrev ? 4 : 12}px ${layout.rowPadX.phone}px 0` : `${groupedWithPrev ? 1 : 5}px ${layout.rowPadX.desktop}px`,
      }}
    >
      {/* Avatar — both sent and received；一组只在组尾画一个头像(sticky 贴滚动区底边),其余几条用等宽占位保持气泡对齐 */}
      {hideAvatar || phoneFailed ? null : <GroupAvatarSlot wide={compactMobile} groupedWithPrev={groupedWithPrev} groupedWithNext={groupedWithNext}>{profile ? (
        <MemberProfileAvatarButton
          member={profile.payload.member}
          testId={AUTOMATION_TEST_IDS.messageAvatarProfileButton}
          avatarSize="sm"
          buttonSize={compactMobile ? 44 : 32}
          messageSenderId={msg.sender_user_id ?? undefined}
          profile={profile}
        />
      ) : avatar}</GroupAvatarSlot>}

      {/* Bubble + meta */}
      <div
        data-message-bubble-column="true" data-actions={compactMobile ? undefined : ''}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: msg.is_mine ? 'flex-end' : 'flex-start',
          // @@@2242 消息列的宽度契约(修复超宽块公式越出气泡)。这一列是 message row 的 flex item,也是整条渲染
          // 链里唯一能拿到「确定宽度」的锚点——气泡/markdown/公式往下全是 fit-content 或 flex-column 的 align-items
          // shrink-to-fit(宽度不确定)。不可断的超宽块公式(KaTeX 单个 inline-block)会把这条不确定链一路顶到公式
          // 内在宽度,而气泡的百分比 max-width 在内在尺寸计算里被当 none 忽略 → 气泡连同整列胀破越出聊天区。
          //   ① flexBasis 定成桌面 70%、手机整行减 90px + minWidth:0 → 本列是确定宽度,不再被内容顶宽;短消息里
          //   ② containerType:inline-size → 本列成为行内尺寸查询容器,气泡即可用 100cqw 拿到确定长度的 max-width
          //      真正封顶(见 bubbleStyle.maxWidth);封顶后气泡内的 .katex-display/pre 的 overflow-x-auto 才在气泡
          //      内横滚。直接给 flex 列上 container-type 会把 auto flex-basis 的内容尺寸算成 0 → 列塌成 0,故必须显式 flexBasis。
          //   ③ 桌面上(手机没有按钮条)这一列再宽出按钮条那一格(--gg-msg-actions-w,messageBubbleChrome.css @@@message-actions),气泡最宽仍是 70%。
          flexBasis: compactMobile ? `calc(100% - ${layout.column.phoneRest}px)` : `calc(${100 * layout.column.desktop}% + var(--gg-msg-actions-w, 0px))`,
          maxWidth: compactMobile ? `calc(100% - ${layout.column.phoneRest}px)` : `calc(${100 * layout.column.desktop}% + var(--gg-msg-actions-w, 0px))`,
          minWidth: 0,
          containerType: 'inline-size', position: 'relative',
          gap: '3px',
        }}
      >
        {/* @@@whisper (#820) — 悄悄话标签（设计稿 .whisper .lbl:标注字号 + 次级字 --muted-fg(要读的字,❌ faint); display:flex; align-items:center; gap:4px）
            is_mine=true → 「悄悄话给 {name} · 仅你与对方可见」；received → 「悄悄话 · 仅你可见」；我名下 agent 的悄悄话 → 「{from} 给 {to} 的悄悄话」 */}
        {msg.is_whisper && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', color: 'var(--muted-fg)', padding: '0 2px' }}>
            <EyeOff size={12} aria-hidden="true" />
            {msg.is_mine
              ? whisperRecipientName
                ? t('message.whisperTo', { name: whisperRecipientName })
                : t('message.whisperBoth')
              : whisperBetween
                ? whisperBetween.to ? t('message.whisperBetween', whisperBetween) : t('message.whisperFrom', whisperBetween)
                : t('message.whisperOnlyYou')}
          </div>
        )}

        {/* @@@2017 元指示行 — 定向兜底徽标(仅旧数据:路由有、正文缺 @) + 转发指示;抽到 MessageMetaRow。 */}
        <MessageMetaRow
          targetingLabels={failure ? [] : mentionRender.fallbackLabels}
          sentByAgent={msg.sent_by_agent} agentSender={msg.is_mine ? msg.agent_sender : null} forwardedFromMessageId={msg.forwarded_from_message_id ?? null} viaApp={msg.via_app ?? null} viaAppSender={msg.is_mine ? null : memberShownName({ displayName: avatarName, alias: memberProfile?.alias })}
        />
        {/* 气泡 + 表情回应这一块(整列宽)。按钮条不长在这一层的边上:短气泡的按钮条会离气泡半屏远(owner 2a)。 */}
        <div style={{ width: '100%', minWidth: 0 }}>
        {/* 气泡行 + 它旁边那一格按钮条(MessageActionBar.tsx @@@message-actions)。行收成 fit-content,我方靠右。 */}
        <MessageActionRow mine={msg.is_mine} actions={compactMobile ? null : {
          live: !streaming && !isRetracted,
          react: { open: showEmojiPicker, onOpenChange: setEmojiPickerOpen, content: showEmojiPicker && (
            <DeferredEmojiQuickPicker onPick={(emoji) => { onReaction(msg.id, emoji); setShowEmojiPicker(false) }} onClose={() => setShowEmojiPicker(false)} />
          ) },
          more: { open: showMoreMenu, onOpenChange: setMoreMenuOpen, content: (narrow) => showMoreMenu && <MsgMoreMenu {...messageActions(() => setShowMoreMenu(false), menuTarget)} hasHoverBar={!narrow} /> },
          onReply: () => { onQuote(msg) },
        }}>
          {msg.is_mine && !msg.retracted_at && sendState && (
            <MessageSendStatus state={sendState} messageId={msg.id} reason={msg.local_send_error} retryable={msg.local_send_retryable} phone={phoneFailed} slot={messageStatusSlot(compactMobile)} />
          )}

          {/* @@@1345 逐成员读回执做成进度圆环(替文字)：本人已发消息显示 ○ 环(填充比例=已读%)，
              点击展开「谁已读/谁未读」名单(readReceiptHandle)。语义文案进 aria-label/title(a11y+可测)。
              @@@1460 与 MessageStatus 互斥：传输瞬态(sending/failed)只显 MessageStatus 小图标、不显环;
              有已读进度时只显环(MessageStatus 已 return null)→ 永远单一指示,无新老双勾。
              showReadReceipt：每条本人消息各自挂环（#2098 owner 要逐条，撤 #1779 只挂末条的降噪）。
              read=0 的空环 = 「已发出、还没人读」(#5649 owner 拍板四态:发送中/已发出/已读/失败;发送中已改成虚线流动环,与空环可区分)。
              Agent 卡 不挂环:它是交给一个 agent 的事件(gugu-dev#181),接没接、做到哪看卡行尾的状态,❌ 再问谁读了。 */}
          {showReadReceipt && msg.is_mine && !card && !msg.retracted_at && sendState !== 'sending' && sendState !== 'failed' && readReceiptTotal != null && readReceiptTotal > 0 && readReceiptRead != null && (() => {
            const ring = (
              <button
                type="button"
                data-testid="message-read-receipt"
                aria-label={readReceiptLabel(readReceiptRead, readReceiptTotal, t)}
                title={readReceiptLabel(readReceiptRead, readReceiptTotal, t)}
                style={{ ...messageStatusSlot(compactMobile), border: 0, background: 'transparent', padding: 0, cursor: readReceiptHandle ? 'pointer' : 'default' }}
              >
                <ReadReceiptRing read={readReceiptRead} total={readReceiptTotal} phoneChat={compactMobile} />
              </button>
            )
            return readReceiptHandle ? <Popover.Trigger handle={readReceiptHandle} payload={msg.id} render={ring} /> : ring
          })()}

          <div
            ref={bubbleRef}
            data-message-bubble data-message-sticker={sticker || undefined} data-message-bubbleless={bubbleless || undefined} data-phone-chat-bubble={compactMobile || undefined} data-phone-fit-text={fitPhoneText || undefined} data-phone-send-failed={phoneFailed || undefined} data-star-slot={timestamp.star ? '' : undefined}
            data-testid={AUTOMATION_TEST_IDS.messageBubbleActionTarget}
            style={phone.selecting ? { ...bubbleStyle, userSelect: 'text', WebkitUserSelect: 'text', WebkitTouchCallout: 'default' } : bubbleStyle} data-bubble-tail={!card && !bubbleless && !msg.is_whisper && !groupedWithNext ? (msg.is_mine ? 'mine' : 'other') : undefined}
            {...bubbleMenuGestures(longPress, openMenuAt, phone.selecting)}
            onPointerDownCapture={(e) => { press.current = { target: e.target, before: pressedSelection(e.currentTarget) } }}
          >
            {/* 名字只在群里收到的、一组的第一条上(DM 头栏已经说了是谁);Agent 卡 自己写着是谁发的。 */}
            {showSender && <BubbleSender chatId={msg.chat_id} phoneChat={compactMobile && isGroup} member={memberProfile} displayName={avatarName} senderId={msg.sender_user_id} profile={profile} webhook={msg.via_webhook ? { chatId: msg.chat_id, id: msg.via_webhook } : null} />}
            {replyQuote}
            {placeholder ? (
              // #1323 模块3 — 撤回文字 --faint-fg→--muted-fg(原偏淡)
              <span className="gg-md-tail-room-inline" style={{ color: 'var(--muted-fg)', fontStyle: 'italic', '--gg-md-tail-text': timestamp.tailText } as React.CSSProperties}>{placeholder}</span>
            ) : (
              <div className={timeInline ? 'gg-md-tail-room' : undefined} style={{ display: 'flex', flexDirection: 'column', alignItems: bubbleless && msg.is_mine ? 'flex-end' : 'flex-start', gap: '4px', '--gg-md-tail-text': timestamp.tailText } as React.CSSProperties}>
                {failure ? <AgentReplyFailureBody message={msg} /> : <MessageBody message={msg} singleEmoji={emoji ?? null} compact={compactMobile} isGroup={isGroup} senderName={avatarName} time={timestamp.text} star={timestamp.star} mention={mentionRender} memberProfiles={memberProfiles} onOpenTopic={onOpenTopic} onOpenFile={onOpenFile} onShowAnnotationSource={onShowMessage} />}
              </div>
            )}
            {!card && <BubbleTime phoneTail={compactMobile && !bubbleless && !msg.is_whisper && !groupedWithNext} iso={msg.created_at} isMine={msg.is_mine} inline={timeInline} hideTime={hideTime} star={timestamp.star} />}
          </div>
        </MessageActionRow>
        {msg.is_mine && !msg.retracted_at && sendState && <MessageDeliveryNotice failure={sendState === 'failed' ? msg.local_send_error : null} final={msg.local_send_retryable === false} blocks={msg.delivery_blocks} undeliveredTo={undeliveredTo ? undeliveredTo.split(',') : undefined} />}

        {/* 表情回应与气泡同侧(#6428):这一层是整列宽,我方气泡行靠 marginLeft:auto 贴右,回应条不跟着贴右就留在整列最左。 */}
        {msg.reactions?.length ? (
          <ReactionBar
            reactions={msg.reactions}
            isMine={msg.is_mine}
            onToggle={(emoji) => onReaction(msg.id, emoji)}
          />
        ) : null}
        </div>{/* closes bubble + reactions block */}
      </div>

      {/* ── 右键:指针处的同一份菜单。手机长按:同一份动作,气泡浮起、菜单贴在它上下(owner 11-05 方案 A;返回键先关它) ── */}
      {compactMobile
        ? phone.mounted && !phone.selecting && <MsgMoreMenu lift={{ open: showMenu, bubble: bubbleRef, touchY: menuPos.y, mine: msg.is_mine }} {...messageActions(() => setShowMenu(false), menuTarget)} />
        : showMenu && <MsgMoreMenu x={menuPos.x} y={menuPos.y} {...messageActions(() => setShowMenu(false), menuTarget)} />}
      {phone.selecting && phone.source && <PhoneTextSelection source={phone.source} onDone={() => phone.setSelecting(false)} onComment={hasWords ? (words) => commentOn(bubbleRef.current!, words) : undefined} />}

    </div>
  )
})
