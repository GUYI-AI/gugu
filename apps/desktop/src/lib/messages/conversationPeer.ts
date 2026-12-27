import { useCallback, useMemo } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { publicAssetPath } from '@gugu/core/shared/ui/publicAssets'
import { useSupport, useSupportDm } from '@/features/support/supportContext'
import type { Identity } from '../displayIdentity'

type Conversation = Pick<ChatItem, 'kind' | 'id' | 'peer_user_id'>
const serviceControls = { showAgent: false, openProfile: false, apps: false, readReceipts: false, createTopic: false }
export type PeerControls = typeof serviceControls

// Preserve the directory's identity and type. Only the verified DM presents this agent as a service.
export function useConversationPeer(chat: Conversation | null | undefined, directory: Readonly<Record<string, Identity>>) {
  const peer = directory[chat?.peer_user_id ?? '']
  const service = !!useSupportDm(chat)
  return useMemo(() => {
    const controls = service ? serviceControls : undefined
    const identity = service && peer ? {
      ...peer, avatar: peer.avatar ? publicAssetPath(peer.avatar) : null,
      owner_user_id: null, gugu_number: null,
    } : peer
    return { identity, controls, isAgent: controls?.showAgent ?? (peer?.type === 'agent') }
  }, [peer, service])
}

// The directory also excludes private agents from discovery. Do not expose an old contact or cached hit.
export function useContactVisibility() {
  const serviceId = useSupport()?.serviceId
  return useCallback((id: string) => id !== serviceId, [serviceId])
}
