import { useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import { notify } from '@/lib/notices'
import { readAssistantShellBridge } from '@/lib/assistantShellBridge'
import { messageForUser } from '@/lib/userFacingError'
import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge'
import { Avatar } from '../Avatar'
import { AvatarEditControl } from '../AvatarEditControl'
import { ownsAgent } from './ownsAgent'

// Who is signed in, read from the shell's self-identity bridge: the session page is another bundle, without its AuthContext.
const subscribeSelf = (listener: () => void) => readSelfIdentityBridge()?.subscribe(listener) ?? (() => {})
const selfUserId = () => readSelfIdentityBridge()?.getSnapshot()?.userId ?? null

/**
 * An agent's face, which its owner changes by clicking it, as a group's managers change the group's (owner 11-30: 「agent 没法
 * 换头像，应该和群一样，点头像可以换」). The shell's contacts store writes it, reached through the actions the shell lends the
 * session page (assistantShellBridge, the same object both trees read): so the session page's cards change it too.
 */
export function OwnedAgentAvatar({ agentId, name, avatar, ownerUserId, removed, size, square, agentStatus, testId = 'agent-avatar' }: {
  agentId: string
  name: string
  avatar: string | null | undefined
  ownerUserId: string | null | undefined
  removed?: boolean
  size: number | 'lg'
  square?: boolean
  /** The status badge the host's face carries. */
  agentStatus?: AgentDisplayStatus
  testId?: string
}) {
  const { t } = useTranslation('contacts')
  const viewerId = useSyncExternalStore(subscribeSelf, selfUserId, () => null)
  const [busy, setBusy] = useState(false)
  const canEdit = ownsAgent(viewerId, ownerUserId, removed)
  const write = async (file: File | null) => {
    setBusy(true)
    try {
      const actions = readAssistantShellBridge()?.getActions()
      if (!actions) throw new Error('Changing an agent avatar is not available here')
      await actions.changeAgentAvatar(agentId, file)
      notify({ title: t('agentAvatar.updated'), tier: 'success' })
    } catch (error) {
      notify({ title: t('agentAvatar.failed'), description: messageForUser(error), tier: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return <AvatarEditControl canEdit={canEdit} busy={busy} hasPicture={!!avatar} square={square} testId={testId} editorPrefix="agent-avatar"
    label={t('agentAvatar.change')}
    face={<Avatar name={name} avatarUrl={avatar ?? null} seed={agentId} size={size} isAgent agentStatus={agentStatus} />}
    editorFace={<Avatar name={name} avatarUrl={avatar ?? null} seed={agentId} size={96} isAgent />}
    onFile={(file) => write(file)}
    onReset={() => write(null)} />
}
