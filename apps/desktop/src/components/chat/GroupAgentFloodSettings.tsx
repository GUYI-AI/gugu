import { AwaitingNetwork } from '@/components/connection/LinkDown';
import { messageForUser } from '@/lib/userFacingError';
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useTopicsOfChat } from '../../hooks/useTopics'
import { subscribeRoomChanges } from '../../lib/roomChanges'
import { subscribeTopicLineChanges } from '../../lib/topicLineChanges'
import { Button } from '../ui/Button'
import { AgentFloodThresholdSetting } from './AgentFloodThresholdSetting'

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
  const selectId = useId()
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
    {error ? <div role="alert">
      {messageForUser(error)}
      <Button variant="ghost" size="sm" onClick={reload}>{t('common.retry')}</Button>
    </div> : null}
    {selected ? <>
      <label htmlFor={selectId} className="block pt-3 pb-1 text-sm font-medium text-[var(--fg)]">{t('group.settings.agentFloodTopics')}</label>
      <select id={selectId} value={selected.chat_id} onChange={(event) => setSelectedId(event.target.value)}
        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--card)] px-2 py-1 text-sm text-[var(--fg)]">
        {topics?.map((topic) => <option key={topic.chat_id} value={topic.chat_id}>{topic.name}</option>)}
      </select>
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
