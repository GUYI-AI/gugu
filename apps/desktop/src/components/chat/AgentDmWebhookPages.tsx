import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft } from '@/lib/icons'
import { useMobileShell } from '../../hooks/useMobileShell'
import { Button } from '../ui/Button'
import { useBackLayer } from '../ui/sheetStack'
import { GroupWebhookDetail, GroupWebhookList } from './GroupWebhookPages'
import { useGroupWebhooks } from './useGroupWebhooks'

/**
 * The webhooks of a private chat with one's own agent: the group's pages on the same `group_webhook_*` chain, with the
 * recipient fixed to that agent (gugu-supabase agent_dm_webhooks). Opened from the agent's settings and from the chat's
 * own details; `onBack` leaves the list (the details page it was opened from).
 */
export function AgentDmWebhookPages({ chatId, agentName, onBack }: { chatId: string; agentName: string; onBack?: () => void }) {
  const { t } = useTranslation('agents')
  const webhooks = useGroupWebhooks(chatId)
  const [selected, setSelected] = useState<string | null>(null)
  const back = selected ? () => setSelected(null) : onBack
  useBackLayer(back, useMobileShell())
  const head = (title: ReactNode) => (
    <div className="mb-4 flex items-center gap-2">
      {back && <Button variant="ghost" size="sm" aria-label={t('settings.back')} onClick={back} data-testid="dm-webhooks-back"><ChevronLeft size={16} /></Button>}
      <h2 className="truncate text-base font-semibold">{title}</h2>
    </div>
  )
  const props = { webhooks, destination: { agentName }, head, bodyStyle: {} }
  return selected ? <GroupWebhookDetail {...props} webhookId={selected} onDeleted={() => setSelected(null)} />
    : <GroupWebhookList {...props} onOpen={setSelected} />
}
