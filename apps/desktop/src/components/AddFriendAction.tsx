import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useFriendRequest } from '@/hooks/useFriendRequest'
import { UserPlus } from '@/lib/icons'
import { FriendRequestSheet, type FriendRequestPeer } from './contacts/FriendRequestSheet'
import { ProfileCardAction } from './contacts/ProfileCardAction'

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
      <ProfileCardAction stacked testId="member-profile-add-friend-button" icon={UserPlus} disabled={pending}
        label={pending ? t('friendSearch.sent', { ns: 'contacts' }) : t('profile.addFriendShort', { ns: 'contacts' })}
        title={pending ? undefined : t('humanDm.addFriend', { ns: 'messaging' })} onClick={() => setWriting(true)} />
      {writing ? <FriendRequestSheet peer={peer} onSend={request} onClose={() => setWriting(false)} /> : null}
    </>
  )
}
