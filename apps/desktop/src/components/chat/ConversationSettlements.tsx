import type { Settlement, SettlementResponse, SessionpageSessionRespondResult, SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { remoteSettlementGap } from '@gugu/session-core/session-record/contract'
import { AgentQuestionCard } from './AgentQuestionCard'
import { SettlementCard } from '@/components/session-watch/TimelineView'
import { latestAgentQuestion } from '../../lib/agents/agentQuestion'
import { passwordAskOf } from '@gugu/core/shared/passwordBetaProtocol'
import { drawsPasswordCard, PasswordRequestDock } from '@/session/renderer/features/apps/session-password-request'
import { ABOVE_COMPOSER_ROOM } from '@gugu/session-chat-ui/password-card'

/**
 * Same question controls as the project conversation, backed by the host's first-answer-wins result. An approval this
 * page can answer is not drawn here: it takes the composer's place (`useSettlementApproval`), as a phone's card of a run
 * still waiting does.
 */
export function ConversationSettlements({ sessionId, settlements, runtime, mobile, machine, busyItemId, respond }: {
  sessionId: string; settlements: Readonly<Record<string, Settlement>>; runtime: SessionpageSessionSummary['runtime']
  mobile?: boolean; machine?: string; busyItemId: string | null
  respond: (input: SettlementResponse) => Promise<SessionpageSessionRespondResult>
}) {
  const pending = Object.values(settlements).filter(item => item.state === 'pending')
  const discussion = latestAgentQuestion(settlements)
  // A question card stays inside the room with its margins, so its keys are never scrolled out of it.
  return <div data-conversation-settlements="" style={{ maxHeight: ABOVE_COMPOSER_ROOM, overflowY: 'auto',
    ['--question-card-room' as string]: `calc(${ABOVE_COMPOSER_ROOM} - 16px)` }}>
    {discussion?.state === 'resolved' && <AgentQuestionCard scope={sessionId} settlement={discussion} respond={answers => respond({ itemId: discussion.itemId, kind: 'question', answers })} />}
    {pending.map(item => drawsPasswordCard(passwordAskOf(item.origin), !!mobile)
      // An Agent's password request as its card: on a computer answered with its vault; on a phone an allowed run.
      ? <PasswordRequestDock key={item.itemId} request={passwordAskOf(item.origin)!} />
      : remoteSettlementGap(runtime, item.kind ?? 'permission', item.questions, item.origin)
      ? <SettlementCard key={item.itemId} settlement={item} runtime={runtime} machine={machine} busy={busyItemId === item.itemId}
          onRespond={input => { void respond(input).catch(() => undefined) }} />
      : item.kind === 'question' && item.questions?.length
        ? <AgentQuestionCard key={item.itemId} scope={sessionId} settlement={item} mobile={mobile}
            onDiscuss={() => respond({ itemId: item.itemId, kind: 'question', discuss: true })}
            respond={answers => respond({ itemId: item.itemId, kind: 'question', answers })} />
        : null)}
  </div>
}
