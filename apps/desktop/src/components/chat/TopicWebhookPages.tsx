import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft } from '@/lib/icons'
import type { WebhookMember } from '../../lib/groups/groupWebhooks'
import { useMobileShell } from '../../hooks/useMobileShell'
import { DetailsPage } from '../details/DetailsParts'
import { Button } from '../ui/Button'
import { useBackLayer } from '../ui/sheetStack'
import { GroupWebhookDetail, GroupWebhookList } from './GroupWebhookPages'
import { useGroupWebhooks } from './useGroupWebhooks'

// The source group determines authority only. Never use its ID or roster for this address.
export function TopicWebhookPages({ topicId, topicName, members, selected, onOpen, onBack }: {
  topicId: string
  topicName: string
  members: readonly WebhookMember[]
  selected: string | null
  onOpen: (id: string) => void
  onBack: () => void
}) {
  const { t } = useTranslation('agents')
  const webhooks = useGroupWebhooks(topicId)
  useBackLayer(onBack, useMobileShell())
  const head = (title: ReactNode) => (
    <div className="mb-4 flex items-center gap-2">
      <Button variant="ghost" size="sm" aria-label={t('settings.back')} onClick={onBack} data-testid="topic-webhooks-back"><ChevronLeft size={16} /></Button>
      <h2 className="truncate text-base font-semibold">{title}</h2>
    </div>
  )
  const props = { webhooks, destination: { members, topicName }, head, bodyStyle: {} }
  return <DetailsPage testId="topic-webhooks">
    {selected ? <GroupWebhookDetail key={selected} {...props} webhookId={selected} onDeleted={onBack} />
      : <GroupWebhookList {...props} onOpen={onOpen} />}
  </DetailsPage>
}
