import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { Identity } from '@/lib/displayIdentity'
import { useFriendRequest } from '@/hooks/useFriendRequest'
import { FriendRequestSheet } from '../contacts/FriendRequestSheet'
import { Button } from '../ui/Button'
import { useToast } from '../toastContext'
import { useReplica, valueOf } from '@/lib/replica'
import { messageForUser } from '@/lib/userFacingError'
import { myBlocks, setBlocked } from '@/lib/safety/safety'
import { useAuth } from '@/store/auth'
import { useActiveChatIdentity, useChatStore } from '@/store/chatContext'
import '@/i18n/registerSafetyCatalog'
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
  return <PeerNotice key={currentUserId + ':' + chatId + ':' + peer.id} peer={peer} currentUserId={currentUserId} />
}

/** What a chat with nothing to show says: `children`, or in a direct chat with somebody I blocked, that I did. */
export function EmptyChatWords({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const chat = useActiveChatIdentity()
  const { identitiesById } = useChatStore('identitiesById')
  const peer = identitiesById[chat?.peer_user_id ?? '']
  const blocks = valueOf(useReplica(myBlocks, user ? [] : null))
  if (chat?.kind !== 'dm' || !user || !peer || !blocks?.some((block) => block.user_id === peer.id)) return children
  return <PeerNotice peer={peer} currentUserId={user.id} />
}

/** Somebody I blocked: nothing of theirs shows above, which this says; else the offer to be friends. */
function PeerNotice(props: { peer: Identity; currentUserId: string }) {
  const { t } = useTranslation('safety')
  const { toast } = useToast()
  const blocked = valueOf(useReplica(myBlocks, []))?.some((block) => block.user_id === props.peer.id)
  if (!blocked) return <FriendshipRequest {...props} />
  const unblock = () => setBlocked(props.currentUserId, props.peer.id, false).catch((error: unknown) => toast(messageForUser(error), 'error'))
  return <div className="system-message-notice" data-testid="human-dm-blocked-notice"><span>
    {t('youBlocked')}{' '}
    <Button variant="ghost" onClick={() => void unblock()}
      className="inline h-auto min-h-0 max-[719px]:min-h-0 border-0 p-0 align-baseline text-[length:inherit] leading-[inherit] font-[inherit] text-[var(--text-secondary)] hover:underline hover:not-data-disabled:bg-transparent">
      {t('unblock')}
    </Button>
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
      className="inline h-auto min-h-0 max-[719px]:min-h-0 border-0 p-0 align-baseline text-[length:inherit] leading-[inherit] font-[inherit] text-[var(--text-secondary)] hover:underline hover:not-data-disabled:bg-transparent">
      {/* The offer keeps its room once sent: the line is centred and would move. */}
      <span className="inline-grid text-start">
        <span aria-hidden className="invisible [grid-area:1/1]">{t('humanDm.addFriend', { ns: 'messaging' })}</span>
        <span className="[grid-area:1/1]">{pending ? t('friendSearch.sent', { ns: 'contacts' }) : t('humanDm.addFriend', { ns: 'messaging' })}</span>
      </span>
    </Button>
  </span>{writing ? <FriendRequestSheet peer={{ id: peer.id, name: peer.display_name, avatarUrl: peer.avatar }} onSend={request} onClose={() => setWriting(false)} /> : null}</div>
}
