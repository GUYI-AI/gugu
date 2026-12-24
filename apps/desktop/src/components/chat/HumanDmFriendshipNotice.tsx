import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { Identity } from '@/lib/displayIdentity'
import { useFriendRequest } from '@/hooks/useFriendRequest'
import { useIsBlocked } from '@/lib/safety'
import { useUnblock } from '../safety/useSafety'
import { FriendRequestSheet } from '../contacts/FriendRequestSheet'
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
  const blocked = useIsBlocked(peer?.id)
  if (kind !== 'dm' || !currentUserId || peer?.type !== 'human') return null
  if (blocked) return <BlockedPeer peerId={peer.id} />
  return <FriendshipRequest key={currentUserId + ':' + chatId + ':' + peer.id} peer={peer} currentUserId={currentUserId} />
}

/** The direct conversation with someone this person blocked: said once, with the way back. */
function BlockedPeer({ peerId }: { peerId: string }) {
  const { t } = useTranslation('messaging')
  const unblock = useUnblock()
  return <div className="system-message-notice" data-testid="human-dm-blocked-notice"><span>
    {t('safety.youBlocked')}{' '}
    <Button variant="ghost" onClick={() => unblock(peerId)}
      className="inline h-auto min-h-0 max-[719px]:min-h-0 border-0 p-0 align-baseline text-[length:inherit] leading-[inherit] font-[inherit] text-[var(--text-secondary)] hover:underline [&:hover:not([data-disabled])]:bg-transparent">{t('safety.unblock')}</Button>
  </span></div>
}

function FriendshipRequest({ peer, currentUserId }: { peer: Identity; currentUserId: string }) {
  const { t } = useTranslation(['messaging', 'contacts'])
  const [writing, setWriting] = useState(false)
  const { offered, pending, request } = useFriendRequest(peer.id, currentUserId)
  // Friends read again (back online) while the note is written: its sheet stays.
  if (!offered && !writing) return null
  return <div className="system-message-notice" data-testid="human-dm-friendship-notice"><span>
    {t('humanDm.notFriends', { ns: 'messaging' })}{' '}
    <Button variant="ghost" disabled={pending} onClick={() => setWriting(true)}
      className="inline h-auto min-h-0 max-[719px]:min-h-0 border-0 p-0 align-baseline text-[length:inherit] leading-[inherit] font-[inherit] text-[var(--text-secondary)] hover:underline [&:hover:not([data-disabled])]:bg-transparent">
      {/* The offer keeps its room once sent: the line is centred and would move. */}
      <span className="inline-grid text-start">
        <span aria-hidden className="invisible [grid-area:1/1]">{t('humanDm.addFriend', { ns: 'messaging' })}</span>
        <span className="[grid-area:1/1]">{pending ? t('friendSearch.sent', { ns: 'contacts' }) : t('humanDm.addFriend', { ns: 'messaging' })}</span>
      </span>
    </Button>
  </span>{writing ? <FriendRequestSheet peer={{ id: peer.id, name: peer.display_name, avatarUrl: peer.avatar }} onSend={request} onClose={() => setWriting(false)} /> : null}</div>
}
