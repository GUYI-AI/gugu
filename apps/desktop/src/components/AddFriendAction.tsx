import { useTranslation } from 'react-i18next'
import { useFriendRequest } from '@/hooks/useFriendRequest'
import { UserPlus } from '@/lib/icons'
import { Button } from './ui/Button'

/** A person's profile card: ask to be friends without leaving the group. Nothing is drawn for a friend or for myself. */
export function AddFriendAction({ peerId, currentUserId }: { peerId: string; currentUserId: string | null }) {
  const { t } = useTranslation(['messaging', 'contacts'])
  const { offered, pending, sending, request } = useFriendRequest(peerId, currentUserId)
  if (!offered) return null
  return (
    <Button size="lg" variant="secondary" className="min-w-0 gap-2" disabled={sending || pending}
      data-testid="member-profile-add-friend-button" onClick={() => void request()}>
      <UserPlus size={16} aria-hidden />
      <span className="truncate">{sending ? t('friendSearch.sending', { ns: 'contacts' }) : pending ? t('friendSearch.sent', { ns: 'contacts' }) : t('humanDm.addFriend', { ns: 'messaging' })}</span>
    </Button>
  )
}
