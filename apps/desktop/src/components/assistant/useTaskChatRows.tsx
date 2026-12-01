import { useMemo, useState, useSyncExternalStore } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { useTranslation } from 'react-i18next'
import { readAssistantTaskChat, subscribeAssistantTaskChats } from '../../lib/assistantTaskChat'
import { taskChatRows, taskChatWindow } from './taskChatRows'
import { Button } from '../ui/Button'
import './assistant-task-chat.css'

/** The task chat's rows: its messages, drawn three-party while it is an assistant task chat. */
export function useTaskChatRows(messages: readonly MessageItem[], ownerId: string | undefined, agentId: string | null | undefined) {
  const task = useSyncExternalStore(subscribeAssistantTaskChats, () => readAssistantTaskChat(ownerId, agentId))
  const { t } = useTranslation('assistant')
  const key = task ? JSON.stringify([ownerId,task]) : ''
  const [history,setHistory] = useState({ key: '',count: 80 })
  const allRows = useMemo(() => taskChatRows(messages, [], task), [messages, task])
  const count = history.key === key ? history.count : 80
  const { rows, earlier } = useMemo(() => taskChatWindow(allRows, count), [allRows, count])
  const listedMessages = useMemo(() => rows.map((row) => row.message), [rows])
  const notice = <>{earlier > 0 ? <div className="task-chat-notice"><Button variant="ghost" size="sm"
    onClick={() => setHistory({ key,count: count + 80 })}>{t('tasks.collaborationOlder')}</Button></div> : null}</>
  return { rows, listedMessages, notice, threeParty: task !== null }
}
