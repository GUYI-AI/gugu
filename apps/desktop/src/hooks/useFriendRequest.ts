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
  // Both cards are keyed by whom they show, so none of this carries over to another person.
  const [writing, setWriting] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false), mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const offered = asks && !reading && friends.state === 'value' && !friends.error && !friends.value.includes(peerId)
  const pending = sentRequests.some(request => request.receiver_id === peerId && request.status === 'pending')
  const open = () => { setNote(''); setError(null); setWriting(true) }
  const cancel = () => { if (!inFlight.current) setWriting(false) }
  const send = async () => {
    if (!peerId || inFlight.current || pending) return
    inFlight.current = true
    setSending(true)
    setError(null)
    try {
      await sendRequest(peerId, note)
      if (mounted.current) setWriting(false)
      toast(t('friendSearch.sentToast'), 'success')
    } catch (failure) {
      // The note stays, to be sent again.
      if (mounted.current) setError(messageForUser(failure))
    } finally {
      inFlight.current = false
      if (mounted.current) setSending(false)
    }
  }
  return { offered, pending, sending, writing: writing && offered && !pending, note, error, setNote, open, cancel, send }
}
