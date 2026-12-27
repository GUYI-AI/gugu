import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useFriendRequest } from '@/hooks/useFriendRequest'
import { UI_EVENTS } from '@/lib/uiEvents'
import { useToast } from '../toastContext'
import { FriendRequestSheet, type FriendRequestPeer } from './FriendRequestSheet'

type Asked = FriendRequestPeer & { currentUserId: string }

/** The request sheet for a place that is not a component, like a notice's action. */
export function FriendRequestHost() {
  const [asked, setAsked] = useState<Asked | null>(null)
  useEffect(() => {
    const open = (event: Event) => setAsked((event as CustomEvent<Asked>).detail)
    window.addEventListener(UI_EVENTS.requestFriend, open)
    return () => window.removeEventListener(UI_EVENTS.requestFriend, open)
  }, [])
  return asked ? <Request key={asked.id} peer={asked} currentUserId={asked.currentUserId} onClose={() => setAsked(null)} /> : null
}

function Request({ peer, currentUserId, onClose }: { peer: FriendRequestPeer; currentUserId: string; onClose: () => void }) {
  const { t } = useTranslation('contacts')
  const { toast } = useToast()
  const { pending, request } = useFriendRequest(peer.id, currentUserId)
  // A request already waiting for an answer is not asked again: say it was sent, and draw no sheet.
  const [sentBefore] = useState(pending)
  useEffect(() => {
    if (!sentBefore) return
    toast(t('friendSearch.sentToast'), 'success')
    onClose()
  }, [sentBefore, toast, t, onClose])
  return sentBefore ? null : <FriendRequestSheet peer={peer} onSend={request} onClose={onClose} />
}
