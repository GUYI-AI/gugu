import { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { hasProfile, type ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { useMyAgent } from '../../hooks/useContact'
import { agentDetailsBridge, type AgentDetails } from '../../lib/agentDetailsBridge'
import { validateAgentAvatarFileCode, type AgentAvatarValidationCode } from '../../lib/agentAvatar'
import { confirmOwnedAgentArchive } from '../../lib/archiveOwnedAgent'
import { contactsService } from '../../lib/contacts'
import { agentFailureAutoReply } from '../../lib/contactsReplicas'
import { rendererLogger } from '../../lib/log'
import { refreshFailure, useReplica, valueOf } from '../../lib/replica'
import { messageForUser } from '../../lib/userFacingError'
import { useContactsStore } from '../../store/contactsContext'
import { useGroupMemberships } from '../contacts/groupMemberships'
import { useToast } from '../toastContext'
import { useAgentPause } from './useAgentPause'

const log = rendererLogger('agents/details')

const AVATAR_VALIDATION_KEYS = {
  'invalid-type': 'settings.profile.invalidType',
  'too-large': 'settings.profile.tooLarge',
  'empty-file': 'settings.profile.emptyFile',
} as const satisfies Record<AgentAvatarValidationCode, string>

/** Reads one agent of mine for whoever is drawing its details, and publishes it (lib/agentDetailsBridge). */
export function AgentDetailsPublisher({ agentId }: { agentId: string }) {
  const { agent } = useMyAgent(agentId) // read by its id when a part of it is not held
  return agent && hasProfile(agent) ? <Publish key={agent.id} agent={agent} /> : null
}

function Publish({ agent }: { agent: ContactWithProfile }) {
  const { t } = useTranslation('agents')
  const { t: contacts } = useTranslation('contacts')
  const { updateAgentProfile, uploadAgentAvatar, removeOwnedAgent, groupChats } = useContactsStore()
  const { toast } = useToast()
  const said = (title: string, what: string) => (error: unknown) => {
    log.error({ agentId: agent.id, error: String(error) }, what)
    toast(title, 'error', messageForUser(error))
  }
  const pause = useAgentPause(agent, said(t('settings.profile.pauseFailed'), 'pause not changed'))
  const autoReply = useReplica(agentFailureAutoReply, [agent.id])
  const autoReplyFailed = !!refreshFailure(autoReply)
  useEffect(() => {
    if (autoReplyFailed) toast(t('settings.profile.failureAutoReplyUnread'), 'error')
  }, [autoReplyFailed, t, toast])
  const memberships = useGroupMemberships(groupChats)
  const groups = memberships.state === 'ready' ? memberships.all(agent.id).length
    : memberships.state === 'error' ? 'failed' as const : undefined

  // The actions close over this render; what is published keeps one set that calls the latest.
  const actions = {
    setPaused: () => void pause.change(),
    saveBio: (bio: string) => updateAgentProfile(agent.id, { bio }).then(() => true, (error: unknown) => {
      said(t('settings.profile.saveFailed'), 'bio not saved')(error)
      return false
    }),
    // Still rejects, so the name stays in its box to be sent again.
    rename: (name: string) => updateAgentProfile(agent.id, { name }).catch((error: unknown) => {
      said(t('settings.profile.saveFailed'), 'name not saved')(error)
      throw error
    }),
    changePicture: async (file: File) => {
      const invalid = validateAgentAvatarFileCode(file)
      if (invalid) return toast(t(AVATAR_VALIDATION_KEYS[invalid]), 'error')
      await uploadAgentAvatar(agent.id, file).catch(said(t('settings.profile.saveFailed'), 'picture not saved'))
    },
    setAutoReply: (on: boolean) => void contactsService.setAgentFailureAutoReply(agent.id, on)
      .then(() => agentFailureAutoReply.set([agent.id], on))
      .catch(said(t('settings.profile.failureAutoReplyFailed'), 'failure auto-reply not changed')),
    archive: async () => {
      try {
        const archived = await confirmOwnedAgentArchive(agent.id, agent.display_name, removeOwnedAgent)
        if (archived) toast(contacts(archived), 'success')
        return !!archived
      } catch (error) {
        said(t('settings.profile.deleteFailed'), 'agent not archived')(error)
        return false
      }
    },
  }
  const latest = useRef(actions)
  latest.current = actions
  const stable = useMemo(() => ({
    setPaused: () => latest.current.setPaused(),
    saveBio: (bio: string) => latest.current.saveBio(bio),
    rename: (name: string) => latest.current.rename(name),
    changePicture: (file: File) => latest.current.changePicture(file),
    setAutoReply: (on: boolean) => latest.current.setAutoReply(on),
    archive: () => latest.current.archive(),
  }), [])

  const details = useMemo<AgentDetails>(() => ({
    name: agent.display_name, bio: agent.bio ?? '', avatar: agent.avatar ?? null, paused: pause.paused,
    autoReply: valueOf(autoReply), groups, ...stable,
  }), [agent.display_name, agent.bio, agent.avatar, pause.paused, autoReply, groups, stable])
  useEffect(() => { agentDetailsBridge().publish(agent.id, details) }, [agent.id, details])
  useEffect(() => () => agentDetailsBridge().publish(agent.id, undefined), [agent.id])
  return null
}
