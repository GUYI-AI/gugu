import { useTranslation } from 'react-i18next'
import { badgeOf } from '@gugu/core/shared/chat-list/attention'
import { PhoneChatChevronLeft } from '@/lib/icons'
import { useChatStoreSelect } from '@/store/chatContext'
import { IconButton } from '../ui/IconButton'
import '@/i18n/registerMessagingCatalog'

export function PhoneBackButton({ conversationId, label, onBack, ...rest }: {
  conversationId: string | null
  /** The button's name while nothing waits elsewhere. */
  label: string
  onBack: () => void
  'data-phone-page-back'?: ''
}) {
  const { t } = useTranslation('messaging')
  const elsewhere = useChatStoreSelect(({ chats }) =>
    badgeOf(chats.filter((chat) => (chat.kind === 'topic' ? chat.source_chat_id : chat.id) !== conversationId)))
  return (
    <IconButton {...rest} data-phone-header-round="" data-conversation-back="" size="lg" aria-label={elsewhere > 0 ? t('chatArea.backToListUnread', { count: elsewhere }) : label} title={t('common.back')} onClick={onBack}>
      <PhoneChatChevronLeft strokeWidth={1.2} />
    </IconButton>
  )
}
