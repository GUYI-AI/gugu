import '@/lib/connection-copy'
import { useTranslation } from 'react-i18next'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { refreshFailure, retryOf, type Reading } from '@/lib/replica'
import { messageForUser } from '@/lib/userFacingError'

/** The chat channels could not be read: WeChat stays listed, and its page says why, with a retry. */
export function ChannelsReadFailed({ reading }: { reading: Reading<unknown> }) {
  const { t } = useTranslation('connections')
  const error = refreshFailure(reading)
  if (!error) return null
  const why = messageForUser(error)
  return <ReadFailed kind="block" message={`${t('connectors.loadFailed')} · ${why}`} onRetry={retryOf(reading)} />
}
