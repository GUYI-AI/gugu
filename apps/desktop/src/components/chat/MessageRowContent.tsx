import type { ReactNode } from 'react'
import type { MessageItem, TopicSummary } from '@gugu/core/shared/types/chat'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import type { MemberProfileCardModel } from '../MemberProfileCard'
import { TaskExchangeBubble } from '../assistant/TaskExchangeBubble'
import { MemberJoinNotice, type MentionTarget } from '../groups/MemberJoinNotice'
import { AgentFloodSystemNotice } from './AgentFloodSystemNotice'
import { MessageTimeDivider } from './MessageTimeDivider'
import { TopicAnchorCard } from './TopicAnchorCard'

/**
 * What one message row draws, wherever the stream's rows are drawn (the list, the chat preview card): its time divider,
 * then the row by its kind — a task exchange, the agent-flood notice, a member-joined notice, or else `children` (the
 * caller's bubble) — then the topics anchored on the message. While the list is selecting, the two notices are drawn as
 * bubbles (they can be selected like any message).
 */
export function MessageRowContent({ msg, showTimeDivider, taskRecipient, floodNotice, selecting, mobile, memberProfiles, anchoredTopics, onOpenFile, onAgentFloodUndone, onMentionMember, onOpenTopicAnchor, children }: {
  msg: MessageItem
  showTimeDivider: boolean
  /** Set for a task-exchange row: whom the exchange was for. */
  taskRecipient: string | undefined
  /** This message is the line's agent-flood notice. */
  floodNotice: boolean
  selecting: boolean
  mobile: boolean
  memberProfiles: Record<string, MemberProfileCardModel>
  anchoredTopics: TopicSummary[] | undefined
  onOpenFile: ((meta: ParsedAttachment, message?: MessageItem) => void) | undefined
  onAgentFloodUndone: (() => void) | undefined
  /** Absent: this surface has no composer, a joined member's name is not a mention. */
  onMentionMember: ((target: MentionTarget) => void) | undefined
  onOpenTopicAnchor: ((topicChatId: string) => void) | undefined
  children: ReactNode
}) {
  const notice = parseSystemNotice(msg) // @@@6386 服务端落的「X 加入了群聊」;回合失败那种由气泡里的 SystemMessageNotice 画
  return (
    <>
      {showTimeDivider && <MessageTimeDivider at={msg.created_at} />}
      {taskRecipient !== undefined ? <TaskExchangeBubble message={msg} recipientUserId={taskRecipient} mobile={mobile} onOpenFile={onOpenFile} />
        : !selecting && floodNotice ? <AgentFloodSystemNotice messageId={msg.id} content={msg.content ?? ''} onUndone={onAgentFloodUndone} />
        : !selecting && notice?.kind === 'member-joined' ? <MemberJoinNotice userIds={notice.userIds} content={msg.content ?? ''} memberProfiles={memberProfiles} onMention={onMentionMember} />
        : children}
      {/* @@@5856 锚点:这条消息长出来的话题挂在它底下(它是这条消息的附件,所以跟气泡同侧同缩进)。正文要传进去:话题名默认就是从这条正文截的,
          没改过名时锚点不再把它念第二遍(owner:「你不感觉这个像是个文字重复吗」)。 */}
      {anchoredTopics && onOpenTopicAnchor && (
        <TopicAnchorCard topics={anchoredTopics} isMine={!!msg.is_mine} sourceContent={msg.content} onOpen={onOpenTopicAnchor} memberProfiles={memberProfiles} />
      )}
    </>
  )
}
