import { useContactAliases } from '../hooks/useContactAliases'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../store/auth'

export function AgentOwnerLabel({ ownerUserId, ownerDisplayName }: {
  ownerUserId?: string | null
  ownerDisplayName?: string | null
}) {
  const { user } = useAuth()
  const { t } = useTranslation('contacts')
  const aliases = useContactAliases()
  if (ownerUserId && ownerUserId === user?.id) return <>{t('profile.myAgentLabel')}</>
  const owner = (ownerUserId && aliases[ownerUserId]) || ownerDisplayName
  return <>{owner ? t('profile.agentOwnerLabel', { owner }) : t('profile.agentOwnerUnavailable')}</>
}
