import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft } from '@/lib/icons'
import { chatService } from '../../lib/chat'
import { replica, useReplica } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { RefreshFailed } from '../ui/RefreshFailed'
import { Button } from '../ui/Button'
import { GroupWebhookDetail, GroupWebhookList } from '../chat/GroupWebhookPages'
import { useGroupWebhooks } from '../chat/useGroupWebhooks'
import type { AgentSettingsPaneProps } from './types'

const webhookDm = replica({
  name: 'webhookDm',
  scope: 'account',
  read: (owner: string, agentId: string) => chatService.getOrCreateDM(owner, agentId),
})

export function AgentWebhookPane({ agent }: AgentSettingsPaneProps) {
  const reading = useReplica(webhookDm, [agent.id])
  return <>
    <RefreshFailed reading={reading} />
    {reading.state === 'unknown' && <Unknown />}
    {reading.state === 'value' && <WebhookPages key={reading.value} chatId={reading.value} agentName={agent.display_name} />}
  </>
}

function WebhookPages({ chatId, agentName }: { chatId: string; agentName: string }) {
  const { t } = useTranslation('agents')
  const webhooks = useGroupWebhooks(chatId)
  const [selected, setSelected] = useState<string | null>(null)
  const head = (title: ReactNode) => (
    <div className="mb-4 flex items-center gap-2">
      {selected && <Button variant="ghost" size="sm" aria-label={t('settings.back')} onClick={() => setSelected(null)}><ChevronLeft size={16} /></Button>}
      <h2 className="truncate text-base font-semibold">{title}</h2>
    </div>
  )
  const props = { webhooks, destination: { agentName }, head, bodyStyle: {} }
  return selected ? <GroupWebhookDetail {...props} webhookId={selected} onDeleted={() => setSelected(null)} />
    : <GroupWebhookList {...props} onOpen={setSelected} />
}
