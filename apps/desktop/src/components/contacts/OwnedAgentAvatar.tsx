import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { contactsService } from '@/lib/contacts'
import { notify } from '@/lib/notices'
import { UI_EVENTS } from '@/lib/uiEvents'
import { messageForUser } from '@/lib/userFacingError'
import { openAssistantScreen } from '@/lib/assistantAppHost'
import { useIsAssistantAvatar } from '@/lib/avatarIdentity'
import { useAuth } from '@/store/auth'
import { Avatar } from '../Avatar'
import { AvatarEditControl } from '../AvatarEditControl'
import { ownsAgent } from './ownsAgent'

/**
 * An agent's face, which its owner changes by clicking it, as a group's managers change the group's (owner 11-30: 「agent 没法
 * 换头像，应该和群一样，点头像可以换」). The write is the identity's own (`contactsService`, both the shell and the session
 * page have it); the shell takes the updated row into its caches from `ownedAgentAvatarChanged`. The assistant's face is
 * its 形象: a click opens the studio instead.
 */
export function OwnedAgentAvatar({ agentId, name, avatar, ownerUserId, removed, size, still, square, agentStatus, testId = 'agent-avatar', openLook }: {
  agentId: string
  name: string
  avatar: string | null | undefined
  ownerUserId: string | null | undefined
  removed?: boolean
  size: number | 'lg'
  still?: boolean
  square?: boolean
  /** The status badge the host's face carries. */
  agentStatus?: AgentDisplayStatus
  testId?: string
  /** Where the assistant's studio is opened from here (its settings already open: their 形象 tab). */
  openLook?: () => void
}) {
  const { t } = useTranslation('contacts')
  const { user } = useAuth()
  const assistant = useIsAssistantAvatar(agentId)
  const [busy, setBusy] = useState(false)
  const canEdit = ownsAgent(user?.id, ownerUserId, removed)
  const write = async (change: () => Promise<ContactUser>) => {
    setBusy(true)
    try {
      window.dispatchEvent(new CustomEvent(UI_EVENTS.ownedAgentAvatarChanged, { detail: await change() }))
      notify({ title: t('agentAvatar.updated'), tier: 'success' })
    } catch (error) {
      notify({ title: t('agentAvatar.failed'), description: messageForUser(error), tier: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return <AvatarEditControl canEdit={canEdit} busy={busy} hasPicture={!!avatar} square={square} testId={testId} editorPrefix="agent-avatar"
    label={t(assistant ? 'agentAvatar.openLook' : 'agentAvatar.change')}
    face={<Avatar name={name} avatarUrl={avatar ?? null} seed={agentId} size={size} isAgent still={still} agentStatus={agentStatus} />}
    editorFace={<Avatar name={name} avatarUrl={avatar ?? null} seed={agentId} size={96} isAgent />}
    onOpen={assistant && user ? (openLook ?? (() => openAssistantScreen('look', user.id))) : undefined}
    onFile={(file) => write(() => contactsService.uploadOwnedAgentAvatar(agentId, file))}
    onReset={() => write(() => contactsService.updateOwnedAgentProfile(agentId, { avatar: null }))} />
}
