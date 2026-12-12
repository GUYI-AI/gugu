import type { ReactNode, Ref } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { ReplySource } from '@gugu/core/shared/replyDelivery'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import type { GroupRosterCandidate } from '@/lib/mention'
import type { ComposerAttachAction } from './ComposerAttachButton'
import type { AgentStatusById } from './agentMentionStatusModels'

export interface ChatMessageComposerProps {
  /** Agent conversations share the project composer, including its live queue controls. */
  conversation?: Partial<import('react').ComponentProps<typeof import('@renderer/lib/chat/agent-conversation-view').AgentConversationComposer>>

  // @@@threads (#957) — opts 加可选 threadRootId：话题视图发送时由 ChatAreaPanel 注入活动话题 id。
  // @@@whisper (#820) — opts 加可选 isWhisper：悄悄话模式下强制设为 true。
  onSend: (content: string, opts?: { clientMessageId?: string; toUserIds?: string[] | null; replyToMessageId?: string | null; threadRootId?: string | null; isWhisper?: boolean; beforeDeliver?: () => Promise<void>; submittedAt?: number; dependsOn?: string; annotations?: import('@gugu/session-core/acp/client').TurnAnnotation[] }) => Promise<void>
  /** 发送前置(agent 私聊的会话就绪)。文字消息把它交给 onSend 的 beforeDeliver,在投递前跑,❌ 挡在上屏之前(C1)。 */
  beforeSend?: () => Promise<void>
  /** Resolves with the last file's message once they are on screen (a text sent with them waits for it); throws if none were kept. */
  onSendAttachments?: (files: File[], opts?: { toUserIds?: string[] | null; replyToMessageId?: string | null; isWhisper?: boolean; caption?: string; annotations?: import('@gugu/session-core/acp/client').TurnAnnotation[]; readOnly?: ReadonlySet<File>; isSticker?: true }) => Promise<string | undefined | void>
  quoteContent?: { messageId?: string; senderName: string; content: string; originalContent?: string | null; source?: ReplySource; attachment?: ParsedAttachment } | null
  onQuoteConsumed?: () => void
  mentionToInsert?: { id: string; name: string; keepSelection?: true } | null
  onMentionInserted?: () => void
  /** A credential-backed chat explicitly opts into the signed-in person's private library. */
  personalStickerShelf?: boolean
  /** Fences outstanding picker reads when the active thread changes inside one chat. */
  threadRootId?: string | null
  chatId?: string | null
  isGroupChat?: boolean
  groupMembers?: GroupRosterCandidate[]
  /** The same subscribed roster that the member panel uses; null means not read yet. */
  groupAgents?: import('@gugu/core/shared/types/chat').GroupAgentItem[] | null
  messages?: readonly MessageItem[]
  currentUserId?: string | null; agentStatuses?: AgentStatusById
  disabled?: boolean
  disabledReason?: string
  // @@@threads — 话题视图下占位文案改「回复话题…」(设计稿 switchThreadIn 行为)；缺省=主线文案。
  placeholder?: string
  attachGlyph?: ReactNode // #7199 助理 App 里是「+」;缺省回形针
  attachMenu?: readonly ComposerAttachAction[] // #7199 给了就把「+」做成菜单(文件 + 这几项);缺省点了直接选文件
  // @@@whisper (#820) — 悄悄话模式：设置后显示 banner + 发送带 isWhisper/toUserIds。
  whisperTarget?: { userId: string; displayName: string } | null
  onExitWhisper?: () => void
  hidden?: boolean
  entryActive?: boolean
  /** The owning phone message surface can close this composer without touching its draft. */
  mobileDismissRef?: Ref<() => void>
  /** Only the ordinary phone group uses the signed fixed keyboard-slot picker. */
  signedPhoneGroup?: boolean
  roomControls?: ReactNode
  /** Lay out the phone transcript above the dock while an inline picker is open. */
  onPhonePanelOpenChange?: (open: boolean) => void
}
