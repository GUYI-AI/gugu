import { AwaitingNetwork } from '@/components/connection/LinkDown';
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useTopicsOfChat } from '../../hooks/useTopics'
import { subscribeRoomChanges } from '../../lib/roomChanges'
import { subscribeTopicLineChanges } from '../../lib/topicLineChanges'
import { AgentFloodThresholdSetting } from './AgentFloodThresholdSetting'
import { SettingsSelectRow } from './groupSettingsUi'
import { Button } from '../ui/Button'
import { ReadFailedLine } from '@/components/ui/ReadFailedLine'
import { messageForUser } from '@/lib/userFacingError'

function GroupThreshold({ chatId }: { chatId: string }) {
  const [revision, setRevision] = useState(0)
  // @@@room-changes — the group's settings moved on its channel (the settings page sits in the open group).
  useEffect(() => subscribeRoomChanges((_viewer, id, kind) => {
    if (id === chatId && kind === 'settings') setRevision((value) => value + 1)
  }), [chatId])
  return <AgentFloodThresholdSetting chatId={chatId} inherits={false} revision={revision} />
}

function TopicThresholds({ chatId }: { chatId: string }) {
  const { t } = useTranslation('messaging')
  const [selectedId, setSelectedId] = useState('')
  const [revision, setRevision] = useState(0)
  const { topics, loading, error, reload } = useTopicsOfChat(chatId)
  const selected = topics ? topics.find((topic) => topic.chat_id === selectedId) ?? topics[0] : undefined
  // The topic inherits the group's value (its room settings) and has its own (the topic's head row, @@@topic-lines).
  const selectedTopicId = selected?.chat_id
  useEffect(() => {
    const bump = () => setRevision((value) => value + 1)
    const stopRoom = subscribeRoomChanges((_viewer, id, kind) => { if (id === chatId && kind === 'settings') bump() })
    const stopTopics = subscribeTopicLineChanges((_viewer, groupId, change) => {
      if (groupId === chatId && (change.kind === 'all' || (change.kind === 'row' && change.topicId === selectedTopicId))) bump()
    })
    return () => { stopRoom(); stopTopics() }
  }, [chatId, selectedTopicId])
  return <>
    {loading ? <AwaitingNetwork><p className="text-sm text-[var(--text-secondary)]">{t('common.loading')}</p></AwaitingNetwork> : null}
    {error ? <ReadFailedLine phone={<div role="alert">
      {messageForUser(error)}
      <Button variant="ghost" size="sm" onClick={reload}>{t('common.retry')}</Button>
    </div>} message={messageForUser(error)} onRetry={reload} /> : null}
    {selected ? <>
      <SettingsSelectRow title={t('group.settings.agentFloodTopics')} value={selected.chat_id} onChange={setSelectedId}
        options={(topics ?? []).map((topic) => [topic.chat_id, topic.name] as const)} />
      <AgentFloodThresholdSetting key={selected.chat_id} chatId={selected.chat_id} inherits revision={revision} />
    </> : null}
  </>
}

/** A group's settings carry only the group's own value; its topics follow it. DMs have topics only. */
export function GroupAgentFloodSettings({ chatId, scope = 'topics' }: { chatId: string; scope?: 'group' | 'topics' }) {
  return <section data-testid="group-agent-flood-settings">
    {scope === 'topics' ? <TopicThresholds chatId={chatId} /> : <GroupThreshold chatId={chatId} />}
  </section>
}
