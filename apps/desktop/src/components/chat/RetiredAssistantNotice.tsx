import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMyAssistant } from '@/lib/myAssistant'
import '@/i18n/registerAssistantCatalog'
import './system-message-notice.css'

const seenKey = (userId: string) => `gugu:assistant-retired-note:${userId}`

/** gugu-dev#1708 The former personal assistant's chat says once, on this device, that it is retired and what stays. */
export function RetiredAssistantNotice({ currentUserId, peerId }: { currentUserId: string; peerId: string }) {
  const mine = useMyAssistant()
  if (mine.state !== 'value' || mine.value.agentId !== peerId) return null
  return <FirstView key={currentUserId} userId={currentUserId} />
}

function FirstView({ userId }: { userId: string }) {
  const { t } = useTranslation('assistant')
  const [shown] = useState(() => {
    if (localStorage.getItem(seenKey(userId))) return false
    localStorage.setItem(seenKey(userId), '1')
    return true
  })
  return shown ? <div className="system-message-notice" data-testid="retired-assistant-notice"><span>{t('retired.chatNote')}</span></div> : null
}
