import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { retiredNoteSeenKey, useRetiredAssistant } from '@/lib/retiredAssistant'
import '@/i18n/registerRetiredAssistantCatalog'
import './system-message-notice.css'

/** gugu-dev#1708 The former personal assistant's chat says once, on this device, that it is retired and what stays. */
export function RetiredAssistantNotice({ currentUserId, peerId }: { currentUserId: string; peerId: string }) {
  const mine = useRetiredAssistant()
  if (mine.state !== 'value' || mine.value.agentId !== peerId) return null
  return <FirstView key={currentUserId} userId={currentUserId} />
}

function FirstView({ userId }: { userId: string }) {
  const { t } = useTranslation('retiredAssistant')
  const [shown] = useState(() => {
    if (localStorage.getItem(retiredNoteSeenKey(userId))) return false
    localStorage.setItem(retiredNoteSeenKey(userId), '1')
    return true
  })
  return shown ? <div className="system-message-notice" data-testid="retired-assistant-notice"><span>{t('chatNote')}</span></div> : null
}
