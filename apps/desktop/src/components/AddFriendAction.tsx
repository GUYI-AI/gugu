import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useFriendRequest } from '@/hooks/useFriendRequest'
import { UserPlus } from '@/lib/icons'
import { FriendRequestSheet, type FriendRequestPeer } from './contacts/FriendRequestSheet'
import { Button } from './ui/Button'

/** A person's profile card: ask to be friends without leaving the group. The card keeps its shape; the note is written in
 * a sheet of its own. Nothing is drawn for a friend or for myself. */
export function AddFriendAction({ peer, currentUserId }: { peer: FriendRequestPeer; currentUserId: string | null }) {
  const { t } = useTranslation(['messaging', 'contacts'])
  const [writing, setWriting] = useState(false)
  const { offered, pending, request } = useFriendRequest(peer.id, currentUserId)
  // Friends read again (back online) while the note is written: its sheet stays.
  if (!offered && !writing) return null
  return (
    <>
      <Button size="lg" variant="secondary" className="min-w-0 gap-2" disabled={pending}
        data-testid="member-profile-add-friend-button" onClick={() => setWriting(true)}>
        <UserPlus size={16} aria-hidden />
        <span className="truncate">{pending ? t('friendSearch.sent', { ns: 'contacts' }) : t('humanDm.addFriend', { ns: 'messaging' })}</span>
      </Button>
      {writing ? <FriendRequestSheet peer={peer} onSend={request} onClose={() => setWriting(false)} /> : null}
    </>
  )
}
