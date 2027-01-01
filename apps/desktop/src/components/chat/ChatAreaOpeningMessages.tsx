import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { PhoneGroupEmpty } from '../../mobile/chat/PhoneGroupEmpty'
import { PhoneMessagesEmpty } from '../../mobile/chat/PhoneMessagesEmpty'
import { EmptyChatWords } from './HumanDmFriendshipNotice'

export function ChatAreaEmptyMessages({ viewportRef, mobile, groupChatId }: {
  viewportRef: Ref<HTMLDivElement>
  mobile: boolean
  groupChatId: string | null
}) {
  const { t } = useTranslation('messaging')
  return <div ref={viewportRef} style={mobile
    ? { flex: 1, minHeight: 0, display: 'grid', gridTemplateRows: 'minmax(0, 1fr)', placeItems: 'center', padding: 16 }
    : { flex: 1, textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--font-body)', padding: '40px 0' }}>
    <EmptyChatWords>{mobile ? groupChatId !== null ? <PhoneGroupEmpty chatId={groupChatId} /> : <PhoneMessagesEmpty /> : t('chatArea.noMessages')}</EmptyChatWords>
  </div>
}
