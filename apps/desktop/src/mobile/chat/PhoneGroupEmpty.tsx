import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { PhoneMessagesEmpty } from './PhoneMessagesEmpty'
import { requestGroupAgentCreation } from '@/lib/uiEvents'

/** A group with no messages yet: the empty page offers creating an agent there (the same for every group). */
export function PhoneGroupEmpty({ chatId }: { chatId: string }) {
  const { t } = useTranslation('messaging')
  return <div data-testid="phone-group-empty">
    <PhoneMessagesEmpty action={<Button variant="secondary" size="sm" onClick={() => requestGroupAgentCreation(chatId)}>{t('chatList.createAgent')}</Button>} />
  </div>
}
