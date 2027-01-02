import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { pickSections } from '@/lib/pick/pickSections'
import { ChatPickSheet } from './ChatPickSheet'
import { personPickRow } from './forwardMessageUtils'
import { useAskForGroupAvatar, type Drawer } from './useGroupAvatarDrawers'

/** 「换人」: whose Agent draws the group's picture instead. */
export function GroupAvatarAgentPicker({ chatId, agents, onSent, onClose }: {
  chatId: string
  agents: readonly Drawer[]
  onSent: () => void
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  const { ask, error } = useAskForGroupAvatar(chatId, onSent)
  const [query, setQuery] = useState('')
  const items = agents.map((agent) => ({
    ...personPickRow({ id: agent.id, name: agent.alias || agent.display_name, avatar: agent.avatar, isAgent: true }),
    also: [agent.display_name],
  }))
  return <ChatPickSheet
    single
    testId="group-avatar-agents"
    title={t('dispatchPick.chooseAgent')}
    onClose={onClose}
    sections={pickSections([{ id: 'agents', items }], query)}
    selected={new Set()}
    onToggle={(id) => { const agent = agents.find((one) => one.id === id); if (agent) void ask(agent) }}
    query={query}
    onQuery={setQuery}
    placeholder={t('dispatchPick.searchAgents')}
    empty={t('dispatchPick.empty')}
    actionLabel=""
    onAction={() => {}}
    error={error}
  />
}
