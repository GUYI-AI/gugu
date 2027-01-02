import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { pickSections } from '@/lib/pick/pickSections'
import { ChatPickSheet } from './ChatPickSheet'
import { personPickRow } from './forwardMessageUtils'
import type { Drawer } from './useGroupAvatarDrawers'

/** 「换人」: whose Agent draws the group's picture instead. */
export function GroupAvatarAgentPicker({ agents, error, onPick, onClose }: {
  agents: readonly Drawer[]
  /** The editor's: both pages are one request, so one send in flight covers them. */
  error: string | null
  onPick: (agent: Drawer) => void
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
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
    onToggle={(id) => { const agent = agents.find((one) => one.id === id); if (agent) onPick(agent) }}
    query={query}
    onQuery={setQuery}
    placeholder={t('dispatchPick.searchAgents')}
    empty={t('dispatchPick.empty')}
    actionLabel=""
    onAction={() => {}}
    error={error}
  />
}
