import { createContext, useContext } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { i18n } from '@/i18n'
import { isSupportDm, type CustomerSupport } from './customerSupport'

export const SupportContext = createContext<CustomerSupport | null>(null)

export function useSupport() {
  return useContext(SupportContext)
}

export function useSupportDm(chat: Parameters<typeof isSupportDm>[0]) {
  const support = useSupport()
  return isSupportDm(chat, support) ? support : null
}

/** The list's line when the last message is a support notice: its card's title. Null for any other conversation. */
export function supportNoticeTitle(chat: ChatItem, support: CustomerSupport | null) {
  const kind = isSupportDm(chat, support) && chat.last_message_support_notice
  return kind ? i18n.t(`customerSupport.notice.${kind}`, { ns: 'messaging' }) : null
}
