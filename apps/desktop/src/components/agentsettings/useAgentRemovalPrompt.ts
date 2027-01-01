import { useTranslation } from 'react-i18next'
import { agentHomeGroup } from '@renderer/features/sidebar/inner-sidebar-scope'
import { readChatSummaries } from '../../lib/chatSummariesBridge'

/**
 * The words that ask before my agent is taken out of groups: one group is named, and so is the group it stays in. The
 * caller draws the question with the confirmation of the surface it is on.
 */
export function useAgentRemovalPrompt() {
  const { t } = useTranslation('agents')
  const { t: messaging } = useTranslation('messaging')
  return (agent: { id: string; name: string }, groups: readonly { id: string; name: string }[]) => {
    const only = groups.length === 1 ? groups[0]! : null
    const home = only ? agentHomeGroup(agent.id, readChatSummaries() ?? new Map()) : null
    return {
      title: only ? t('details.groups.removeOne', { name: agent.name, group: only.name })
        : t('details.groups.removeMany', { name: agent.name, count: groups.length }),
      description: only && home && home.chatId !== only.id ? messaging('group.memberList.removeOwnAgentStays', { group: home.name }) : undefined,
      confirmLabel: messaging('group.memberList.removeOwnAgentConfirm'),
    }
  }
}
