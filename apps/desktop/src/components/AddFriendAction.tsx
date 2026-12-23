import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useFriendRequest } from '@/hooks/useFriendRequest'
import { UserPlus } from '@/lib/icons'
import { FriendRequestNote } from './FriendRequestNote'
import { Button } from './ui/Button'

/** A profile card's main buttons, with 「添加好友」 beside them for a person who is not a friend yet: ask to be friends
 * without leaving the group, the note opening under the row. `peerId` null offers nothing (a bot, someone who left). */
export function ContactActionRow({ peerId, currentUserId, children }: { peerId: string | null; currentUserId: string | null; children: ReactNode }) {
  const { t } = useTranslation(['messaging', 'contacts'])
  const { offered, pending, sending, writing, note, error, setNote, open, cancel, send } = useFriendRequest(peerId, currentUserId)
  return (
    <>
      <div className="grid auto-cols-fr grid-flow-col gap-2 empty:hidden">
        {children}
        {offered && !writing ? (
          <Button size="lg" variant="secondary" className="min-w-0 gap-2" disabled={pending}
            data-testid="member-profile-add-friend-button" onClick={open}>
            <UserPlus size={16} aria-hidden />
            <span className="truncate">{pending ? t('friendSearch.sent', { ns: 'contacts' }) : t('humanDm.addFriend', { ns: 'messaging' })}</span>
          </Button>
        ) : null}
      </div>
      {writing ? <FriendRequestNote note={note} sending={sending} error={error} onNote={setNote} onCancel={cancel} onSend={() => void send()} /> : null}
    </>
  )
}
