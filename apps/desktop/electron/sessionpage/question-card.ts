// gugu-dev#181 ⑨「需要你」: what waits on a person while an agent works on a group's message goes into that group too, as a
// card the agent posts quoting that message: a question it asks, and every other Ask (an approval) without its content
// (@@@ask-cards). Its owner answers through the host, which updates this same card.
//   · Only a group or its topic: in a direct chat the agent's chat page already shows the Ask under the conversation.
//   · The message id is the question's own uuid when it has one, and is committed before the write either way.
import { randomUUID } from 'node:crypto'
import type { RemoteSessionCaller } from '@gugu/session-core/session-record/contract'
import { parseConversationLink } from '@gugu/core/shared/ui/guguLink'
import { serializeComposerCard } from '@gugu/core/shared/ui/agentCardModels'
import { makeChatClient } from '../supabase'
import type { AskCardDestination, AskStarted } from '../session/main/core/asks/ask-cards'
import { sessionHostCopy } from '../session/main/core/host-copy'

const OWN_MESSAGE_ID = /^agent-question:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

export async function postAskCard({ auth, caller, ask, currentSource, remember }: {
  auth: { accessToken: string; userId: string }
  /** The asking session, as the host knows it (its agent, this machine). */
  caller: Pick<RemoteSessionCaller, 'agentUserId' | 'deviceId' | 'deviceLabel' | 'sessionId'>
  ask: AskStarted
  /** The message the session's running turn answers, for an Ask that does not name one. */
  currentSource: (sessionId: string) => Promise<string | undefined>
  remember: (card: AskCardDestination) => boolean
}): Promise<void> {
  const link = ask.sourceLink ?? await currentSource(ask.sessionId)
  const source = link ? parseConversationLink(link) : null
  if (!source?.messageId) return
  const chat = makeChatClient(auth.accessToken)
  const { data: room, error: roomError } = await chat.from('chats').select('kind').eq('id', source.chatId).maybeSingle()
  if (roomError) throw new Error(`read chat ${source.chatId}: ${roomError.message}`)
  const kind = (room as { kind?: string } | null)?.kind
  if (kind !== 'group' && kind !== 'topic') return
  if (!caller.agentUserId) throw new Error('the agent has no 咕咕 identity yet')
  const messageId = OWN_MESSAGE_ID.exec(ask.itemId)?.[1] ?? randomUUID()
  const questionId = `agent-question:${messageId}`
  // The words go out only when the agent chose the message they were asked from (@@@ask-cards).
  const questions = ask.sourceLink ? ask.questions : undefined
  const first = questions?.[0]
  const onePick = questions?.length === 1 && first?.multiSelect !== true
  // Persist the public destination before the network write: a crash after posting must not lose settlement replay.
  if (!remember({ chatId: source.chatId, messageId, ownerUserId: auth.userId })) return
  const { error } = await chat.rpc('send_message_idempotent', {
    p_message_id: messageId,
    p_chat_id: source.chatId,
    p_sender_user_id: caller.agentUserId,
    p_to_user_ids: [],
    p_content: serializeComposerCard({
      v: 1,
      type: 'question',
      text: first?.question ?? sessionHostCopy().askCard,
      options: onePick ? first!.options.map((option) => option.name) : [],
      ...(questions ? { questions } : {}),
      ownerUserId: auth.userId,
      questionId,
      // `itemId` marks a card without words; one with words needs it only under another id (`QuestionCard.itemId`).
      ...(questions && ask.itemId === questionId ? {} : { itemId: ask.itemId }),
      sessionId: caller.sessionId,
      projectId: ask.projectId,
      deviceId: caller.deviceId,
      machineLabel: caller.deviceLabel ?? '',
    }),
    p_content_type: 'card',
    p_reply_to_message_id: source.messageId,
    p_thread_root_id: null,
    p_is_thread_root: false,
    p_is_whisper: false,
  })
  if (error) throw new Error(`write failed: ${error.message}`)
}
