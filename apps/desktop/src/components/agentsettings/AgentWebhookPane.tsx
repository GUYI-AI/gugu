import { chatService } from '../../lib/chat'
import { replica, useReplica } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { RefreshFailed } from '../ui/RefreshFailed'
import { AgentDmWebhookPages } from '../chat/AgentDmWebhookPages'
import type { AgentSettingsPaneProps } from './types'

const webhookDm = replica({
  name: 'webhookDm',
  scope: 'account',
  read: (owner: string, agentId: string) => chatService.getOrCreateDM(owner, agentId),
})

export function AgentWebhookPane({ agent, onBack }: AgentSettingsPaneProps & { onBack?: () => void }) {
  const reading = useReplica(webhookDm, [agent.id])
  return <>
    <RefreshFailed reading={reading} />
    {reading.state === 'unknown' && <Unknown />}
    {reading.state === 'value' && <AgentDmWebhookPages key={reading.value} chatId={reading.value} agentName={agent.display_name} onBack={onBack} />}
  </>
}
