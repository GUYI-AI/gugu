import type { ReactNode } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { PhoneMessageAvatar } from '../chat/PhoneMessageAvatar'

/**
 * 消息列表里一个对话的头像:群用群自己的头像(#2600 owner 11-13)。手机上套 PhoneMessageAvatar 那一格;
 * 桌面头像照旧(界面减法 #69:在跑的智能体数不挂在头像上,状态看行尾和群内侧栏)。
 */
export function PhoneProjectChatAvatar({ mobile, children }: { chat: ChatItem; mobile: boolean; children: ReactNode }) {
  return mobile ? <PhoneMessageAvatar>{children}</PhoneMessageAvatar> : children
}
