import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { friendIds } from '@/lib/contactsReplicas'
import { useReplica, useReplicaFetching } from '@/lib/replica'
import { messageForUser } from '@/lib/userFacingError'
import { useContactsStore } from '@/store/contactsContext'
import { useTeamAccount } from '@/features/team/context'
import { useToast } from '@/components/toastContext'

/** Whether a friend request can be offered for this person, and sending it. Friends not read, or a read that failed,
 * prove nothing; a team account's peer may be a colleague, who needs no request (a refused send still says why). */
export function useFriendRequest(peerId: string | null, currentUserId: string | null) {
  const { t } = useTranslation('contacts')
  const { toast } = useToast()
  const { sendRequest, sentRequests } = useContactsStore()
  const team = useTeamAccount()
  const asks = !team && !!currentUserId && !!peerId && peerId !== currentUserId
  const friends = useReplica(friendIds, asks ? [] : null)
  const reading = useReplicaFetching(friendIds, [])
  // The send in progress is kept with whom it is for: another person on the same card is not "sending".
  const subject = `${currentUserId}:${peerId}`
  const [sendingFor, setSendingFor] = useState<string | null>(null)
  const sending = sendingFor === subject
  const inFlight = useRef<string | null>(null), mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const offered = asks && !reading && friends.state === 'value' && !friends.error && !friends.value.includes(peerId)
  const pending = sentRequests.some(request => request.receiver_id === peerId && request.status === 'pending')
  const request = async () => {
    if (!peerId || inFlight.current === subject || pending) return
    inFlight.current = subject
    setSendingFor(subject)
    try {
      // Reuse the existing request API, with no greeting that could become a chat message.
      await sendRequest(peerId)
      if (mounted.current) toast(t('friendSearch.sentToast'), 'success')
    } catch (error) {
      if (mounted.current) toast(t('friendSearch.sendFailed', { detail: messageForUser(error) }), 'error')
    } finally {
      if (inFlight.current === subject) inFlight.current = null
      if (mounted.current) setSendingFor(current => current === subject ? null : current)
    }
  }
  return { offered, pending, sending, request }
}
