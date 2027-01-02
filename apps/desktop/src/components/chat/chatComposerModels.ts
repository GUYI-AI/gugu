import type { ChatPassage } from './messageQuoteContent'
import type { ReactNode, Ref } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { ReplySource } from '@gugu/core/shared/replyDelivery'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import type { GroupRosterCandidate } from '@/lib/mention'
import type { AgentStatusById } from './agentMentionStatusModels'

export interface ChatMessageComposerProps {

  // @@@whisper (#820) — opts 加可选 isWhisper：悄悄话模式下强制设为 true。
  onSend: (content: string, opts?: { clientMessageId?: string; toUserIds?: string[] | null; replyToMessageId?: string | null; isWhisper?: boolean; beforeDeliver?: () => Promise<void>; submittedAt?: number; dependsOn?: string; annotations?: import('@gugu/session-core/acp/client').TurnAnnotation[] }) => Promise<void>
  /** 发送前置(agent 私聊的会话就绪)。文字消息把它交给 onSend 的 beforeDeliver,在投递前跑,❌ 挡在上屏之前(C1)。 */
  beforeSend?: () => Promise<void>
  /** Resolves with the last file's message once they are on screen (a text sent with them waits for it); throws if none were kept. */
  onSendAttachments?: (files: File[], opts?: { toUserIds?: string[] | null; replyToMessageId?: string | null; isWhisper?: boolean; caption?: string; annotations?: import('@gugu/session-core/acp/client').TurnAnnotation[]; readOnly?: ReadonlySet<File>; smaller?: ReadonlyMap<File, () => Promise<File>>; isSticker?: true }) => Promise<string | undefined | void>
  quoteContent?: { passages?: readonly ChatPassage[]; messageId?: string; senderName: string; content: string; originalContent?: string | null; source?: ReplySource; attachment?: ParsedAttachment
    /** Restored from disk: only the message's id and audience are held (`stored`); `unloaded` = it is not at hand. */
    stored?: true; unloaded?: true } | null
  onRemovePassage?: (id: string) => void
  onLocatePassage?: (messageId: string) => void
  onQuoteConsumed?: () => void
  mentionToInsert?: { id: string; name: string; keepSelection?: true } | null
  onMentionInserted?: () => void
  /** A credential-backed chat explicitly opts into the signed-in person's private library. */
  personalStickerShelf?: boolean
  chatId?: string | null
  isGroupChat?: boolean
  groupMembers?: GroupRosterCandidate[]
  /** The same subscribed roster that the member panel uses; null means not read yet. */
  groupAgents?: import('@gugu/core/shared/types/chat').GroupAgentItem[] | null
  messages?: readonly MessageItem[]
  currentUserId?: string | null; agentStatuses?: AgentStatusById
  disabled?: boolean
  disabledReason?: string
  placeholder?: string
  hidden?: boolean
  entryActive?: boolean
  /** The owning phone message surface can close this composer without touching its draft. */
  mobileDismissRef?: Ref<() => void>
  /** The phone's room controls (topics, agents), drawn in the composer's tool row. */
  roomControls?: ReactNode
  /** Lay out the phone transcript above the dock while an inline picker is open. */
  onPhonePanelOpenChange?: (open: boolean) => void
}

/** Whom the composer is whispering to, resolved from its draft, and the way out. */
export type ComposerAudience = { whisperTarget?: { userId: string; displayName: string } | null; onExitWhisper?: () => void
  /** Why what is in the box may not go to whom it is addressed now; it stays in the box. */
  heldBack?: string }
