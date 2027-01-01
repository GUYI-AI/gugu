import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { QuestionCard } from '@gugu/core/shared/ui/agentCardModels'
import type { Settlement } from '@gugu/session-core/session-record/contract'
import { ApprovalCard, MessageProvider } from '@gugu/session-ui/react/components'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { useLocale } from '@/i18n'
import { useTheme } from '@/store/theme'
import type { useTimelineSession } from '@/components/session-watch/use-timeline-session'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { AgentHarnessIcon } from '../AgentHarnessIdentity'
import { AgentMarkGlyph } from '../AgentMarkGlyph'
import { answerOf } from '../needsYou/bellAnswers'
import { Button } from '../ui/Button'
import { openAgentCardSession } from './openAgentCardSession'
import { useSettlementApproval } from './settlement-approval'
import '../../i18n/registerQuestionsCatalog'

type Read = ReturnType<typeof useTimelineSession>
type Ended = 'allowed' | 'rejected' | 'answered' | 'ended'

/** How the card's published result reads (`QuestionCard.itemId`): never more than how the Ask ended. */
function publishedEnd(settled: NonNullable<QuestionCard['settled']>): Ended {
  const decision = settled.state === 'answered' ? settled.answers[0]?.selected[0] : undefined
  if (decision === 'allowed' || decision === 'rejected') return decision
  return settled.state === 'answered' ? 'answered' : 'ended'
}

/** The owner's own reading, before the card's result arrives. */
function readEnd(settlement: Settlement): Ended {
  const answer = answerOf(settlement)
  if (answer !== 'handled') return answer
  return settlement.state === 'resolved' ? 'answered' : 'ended'
}

/**
 * The group card of an Ask whose content stays with its owner (@@@ask-cards): everyone reads that it waits and how it
 * ended. Its owner, and nobody else, reads the Ask from its session and answers it here, with the controls the session
 * itself draws.
 */
export function AskCardView({ card, agentUserId, time, mobile, mine, openable, ownerName, settlement, read }: {
  card: QuestionCard
  agentUserId: string
  time: ReactNode
  mobile: boolean
  mine: boolean
  openable: boolean
  ownerName: string
  settlement: Settlement | null
  read: Pick<Read, 'link' | 'respond'>
}) {
  const { t } = useTranslation('questions')
  const end = card.settled ? publishedEnd(card.settled) : settlement && settlement.state !== 'pending' ? readEnd(settlement) : null
  return <div className="question-message-card" data-testid="composer-card" data-card-type="question">
    <div className="question-message-card__head"><AgentHarnessIcon agentId={agentUserId} size={16} /><span>{t('ask.head')}</span><span>{time}</span></div>
    {end
      ? <p className="question-message-card__state" data-testid="ask-card-end">{t(`ask.${end}`)}</p>
      : mine && settlement && read.link === 'ok'
        ? <OwnerApproval sessionId={card.sessionId} settlement={settlement} mobile={mobile} respond={read.respond} />
        : <p className="question-message-card__waiting"><AgentMarkGlyph kind="warn" />{t('ask.waiting', { name: ownerName })}</p>}
    {!end && mine && settlement && read.link !== 'ok' && <p className="question-message-card__state">{t('ask.unavailable')}</p>}
    {!end && openable && <Button variant="ghost" size="sm" onClick={() => void openAgentCardSession(card)}>{t('ask.open')}</Button>}
  </div>
}

/** The session's approval card for this one Ask; one its own card draws elsewhere (a password run) leaves the waiting line. */
function OwnerApproval({ sessionId, settlement, mobile, respond }: {
  sessionId: string
  settlement: Settlement
  mobile: boolean
  respond: Read['respond']
}) {
  const { resolvedLocale } = useLocale()
  const { theme } = useTheme()
  const approval = useSettlementApproval({
    sessionId, settlements: { [settlement.itemId]: settlement }, mobile, respond,
    // A runtime's request gets a card only from a chat-UI session, and a host's ask is answered the same on either.
    runtime: 'acp',
    // There is no composer here to give a refused note back to; the failure itself is said.
    restoreNote: () => undefined,
  })
  if (!approval) return null
  return <SessionUiTheme theme={theme}><MessageProvider locale={resolvedLocale} translate={translateSessionMessage}>
    <ApprovalCard request={approval.request} mobile={mobile} takesFocus={false} onResolve={approval.resolve} />
  </MessageProvider></SessionUiTheme>
}
