import { Button } from '../ui/Button'
import { Unknown } from '../ui/Unknown'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useChatStore } from '@/store/chatContext'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import { readAssistantShellBridge } from '../../lib/assistantShellBridge'
import {OPEN_ASSISTANT_TASK_CHAT} from '../../lib/assistantTaskChat'
import {useAssistantWorkOwnerId} from '../../lib/assistantWorkReadBridge'
import {assistantWorkTarget} from '../../lib/assistantWorkTarget'
import {useAssistantWorkRecords,useAssistantWorkTitles} from '../assistant/assistant-work-records'
import { parseConversationLink } from '@gugu/core/shared/ui/guguLink'

/** A small, factual association on the original request; never a synthetic progress or completion signal. */
export const ActivitySourceBadge = observer(function ActivitySourceBadge({ chatId, messageId }: { chatId: string; messageId: string }) {
  const { t } = useTranslation('assistant')
  const owner=useAssistantWorkOwnerId()
  const assistant = readAssistantShellBridge()?.getSnapshot()
  const records=useAssistantWorkRecords(assistant?.chatId===chatId?owner:null,assistant?.assistant?.id??'')
  const works=useAssistantWorkTitles(owner,records.state==='value'?records.value:null)
  // Not read yet (or unreadable): no badge — it is an association drawn after the message, ❌ a placeholder in the bubble.
  const sessions = !works ? [] : works.filter(work=>{
    const source = work.source_link?parseConversationLink(work.source_link):null
    return source?.chatId === chatId && source.messageId === messageId
  }).flatMap(work=>work.executors.map(executor=>({...assistantWorkTarget(work,executor.session_id)!,titleKnown:work.titleKnown})))
  const {identitiesById}=useChatStore('identitiesById')
  const names=useShownAgentName(sessions.map(session=>({name:session.title??'',createdAt:identitiesById[session.taskAgentId??'']?.created_at??undefined})))
  if (!assistant?.assistant || assistant.chatId !== chatId) return null
  if (!sessions.length) return null
  return <span className="activity-source-links">
    {sessions.map((session,index) => <Button variant="ghost" size="sm" key={`${session.workId}:${session.task.sessionId}`}
      className="activity-source-link" title={names[index]} aria-label={t('links.task', { title: names[index] })}
      onClick={() => window.dispatchEvent(new CustomEvent(OPEN_ASSISTANT_TASK_CHAT,{detail:session}))}>
      <span aria-hidden="true">↗</span>{session.titleKnown ? <span>{names[index]}</span> : <Unknown className="w-16" />}
    </Button>)}
  </span>
})

import './agent-question-card.css'
