import type { MessageItem } from '@gugu/core/shared/types/chat'
import { computeGroupedWithPrev } from '@gugu/core/shared/ui/messageListModels'
import type { MemberProfileCardModel } from '../MemberProfileCard'
import { shouldShowTimeDivider } from './messageRowTime'

/**
 * Where a message's row sits among its neighbours, wherever the stream's rows are drawn (the list, the chat preview card).
 * 连续消息合组：同一发送者、无时间分隔线切断、双方都是普通消息时，后续消息隐藏头像+名字/时间行，
 * 只留气泡（间距也收紧）。whisper 形态特殊，不参与合组。`prevMsg` / `nextMsg`: the neighbouring rows' messages, null
 * when there is none or it is not a message row.
 */
export function messageRowPlacement(messages: MessageItem[], index: number, msg: MessageItem, prevMsg: MessageItem | null, nextMsg: MessageItem | null) {
  const showTimeDivider = shouldShowTimeDivider(messages, index)
  return {
    showTimeDivider,
    groupedWithPrev: computeGroupedWithPrev({ showTimeDivider, prevMsg, msg, prevIsThreadRoot: false }),
    groupedWithNext: !!nextMsg && computeGroupedWithPrev({ showTimeDivider: shouldShowTimeDivider(messages, index + 1), prevMsg: msg, msg: nextMsg, prevIsThreadRoot: false }),
  }
}

/** The sender's profile a row draws: @@@2051 null=注销,无档、非 agent. */
export function senderProfile(msg: MessageItem, profiles: Readonly<Record<string, MemberProfileCardModel>>): MemberProfileCardModel | null {
  return msg.sender_user_id === null ? null : (profiles[msg.sender_user_id] ?? null)
}
