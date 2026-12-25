import { useTranslation } from 'react-i18next'
import { badgeOf } from '@gugu/core/shared/chat-list/attention'
import { PhoneChatChevronLeft } from '@/lib/icons'
import { useChatStoreSelect } from '@/store/chatContext'
import { Chip } from '../ui/Chip'
import { IconButton } from '../ui/IconButton'
import '@/i18n/registerMessagingCatalog'

/**
 * A phone conversation's way back, with what waits in the other conversations inside it, counted as the app icon counts
 * it. `conversationId` is the one on screen: it and its topics are not counted.
 */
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
    <IconButton {...rest} data-phone-header-round="" size="lg" aria-label={elsewhere > 0 ? t('chatArea.backToListUnread', { count: elsewhere }) : label} title={t('common.back')} onClick={onBack}>
      <PhoneChatChevronLeft />
      {elsewhere > 0 ? <Chip shape="count" className="gg-phone-back-count">{elsewhere > 99 ? '99+' : elsewhere}</Chip> : null}
    </IconButton>
  )
}
