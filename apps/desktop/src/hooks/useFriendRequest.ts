import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { friendIds } from '@/lib/contactsReplicas'
import { useReplica, useReplicaFetching } from '@/lib/replica'
import { useContactsStore } from '@/store/contactsContext'
import { edition } from '@gugu/edition/renderer'
import { useToast } from '@/components/toastContext'

/** Whether a friend request can be offered for this person, and sending it. Friends not read, or a read that failed,
 * prove nothing, and neither does an organization directory not yet read: someone in it needs no request. */
export function useFriendRequest(peerId: string | null, currentUserId: string | null) {
  const { t } = useTranslation('contacts')
  const { toast } = useToast()
  const { sendRequest, sentRequests } = useContactsStore()
  const directory = edition.directory.useMembers()
  // No section: there is no organization to read. A section without a count has not been read.
  const needsNone = (!!directory.section && directory.section.count === undefined) || directory.people.some(person => person.id === peerId)
  const asks = !!currentUserId && !!peerId && peerId !== currentUserId
  const friends = useReplica(friendIds, asks ? [] : null)
  const reading = useReplicaFetching(friendIds, [])
  // The send in progress is kept with whom it is for: another person on the same card is not "sending".
  const subject = `${currentUserId}:${peerId}`
  const [sendingFor, setSendingFor] = useState<string | null>(null)
  const sending = sendingFor === subject
  const inFlight = useRef<string | null>(null), mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const offered = asks && !needsNone && !reading && friends.state === 'value' && !friends.error && !friends.value.includes(peerId)
  const pending = sentRequests.some(request => request.receiver_id === peerId && request.status === 'pending')
  /** Rejects when the send failed: the note's sheet says so and keeps the note. A request that became waiting while the
   * note was written is one such failure, answered by the server: returning quietly here would close the sheet as if the
   * note had been sent. */
  const request = async (note: string) => {
    if (!peerId || inFlight.current === subject) return
    inFlight.current = subject
    setSendingFor(subject)
    try {
      await sendRequest(peerId, note)
      if (mounted.current) toast(t('friendSearch.sentToast'), 'success')
    } finally {
      if (inFlight.current === subject) inFlight.current = null
      if (mounted.current) setSendingFor(current => current === subject ? null : current)
    }
  }
  return { offered, pending, sending, request }
}
