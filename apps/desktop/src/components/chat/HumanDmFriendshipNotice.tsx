import { useTranslation } from 'react-i18next'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { Identity } from '@/lib/displayIdentity'
import { useFriendRequest } from '@/hooks/useFriendRequest'
import { FriendRequestNote } from '../FriendRequestNote'
import { Button } from '../ui/Button'
import './system-message-notice.css'

type Props = {
  chatId: string
  kind: ChatItem['kind'] | undefined
  currentUserId: string | null
  peer: Identity | undefined
}

/** Desktop and phone share this stream footer. */
export function HumanDmFriendshipNotice({ chatId, kind, currentUserId, peer }: Props) {
  if (kind !== 'dm' || !currentUserId || peer?.type !== 'human') return null
  return <FriendshipRequest key={currentUserId + ':' + chatId + ':' + peer.id} peerId={peer.id} currentUserId={currentUserId} />
}

function FriendshipRequest({ peerId, currentUserId }: { peerId: string; currentUserId: string }) {
  const { t } = useTranslation(['messaging', 'contacts'])
  const { offered, pending, sending, writing, note, error, setNote, open, cancel, send } = useFriendRequest(peerId, currentUserId)
  if (!offered) return null
  return <div data-testid="human-dm-friendship-notice">
    <div className="system-message-notice"><span>
      {t('humanDm.notFriends', { ns: 'messaging' })}{' '}
      {writing ? null : <Button variant="ghost" disabled={pending} onClick={open}
        className="inline h-auto min-h-0 max-[719px]:min-h-0 border-0 p-0 align-baseline text-[length:inherit] leading-[inherit] font-[inherit] text-[var(--text-secondary)] hover:underline [&:hover:not([data-disabled])]:bg-transparent">
        {pending ? t('friendSearch.sent', { ns: 'contacts' }) : t('humanDm.addFriend', { ns: 'messaging' })}
      </Button>}
    </span></div>
    {writing ? <FriendRequestNote className="mx-auto w-full max-w-[420px] px-3 pb-2" note={note} sending={sending} error={error} onNote={setNote} onCancel={cancel} onSend={() => void send()} /> : null}
  </div>
}
