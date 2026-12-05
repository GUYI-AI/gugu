import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { QuestionCard } from '@gugu/core/shared/ui/agentCardModels'
import type { Settlement, SettlementQuestion } from '@gugu/session-core/session-record/contract'
import { parseQuestionAnswers, questionAnswerError } from '@gugu/session-core/session-record/question-answer'
import { useTimelineSession } from '@/components/session-watch/use-timeline-session'
import { useDevicesStore } from '../../store/devicesContext'
import { useChatStore } from '../../store/chatContext'
import { useAuth } from '../../store/auth'
import { questionAnsweredText } from '../../lib/questionCardAnswer'
import { AgentMarkGlyph } from '../AgentMarkGlyph'
import { composerCardCopy } from '../../lib/composerCardCopy'
import { useAvatarIdentity } from '../../lib/avatarIdentity'
import { unknownMemberName } from '../../lib/memberFallbackName'
import { sessionTimelineClient } from '@/components/session-watch/sessionTimelineClient'
import { AgentHarnessIcon } from '../AgentHarnessIdentity'
import { Button } from '../ui/Button'
import { openAgentCardSession } from './openAgentCardSession'
import { AgentQuestionCard } from './AgentQuestionCard'
import { AgentQuestionAnswers } from './AgentQuestionAnswers'
import { Markdown } from '../markdown/Markdown'
import '../../i18n/registerQuestionsCatalog'

/**
 * gugu-dev#181 ⑨ 问题卡:agent 在群里问它的主人,引用它正回的那一条。与 Agent 卡 同一个面:是什么(右上时刻)、问题、选项、一行状态。
 * 待答时主人读会话结算；结束后宿主更新原消息，让同事及离线回来的设备读取同一份结果。
 * 主人的完整题目沿用同一宿主结算口,统一核对后提交；旧宿主没有完整题目时保留原有引用回答路径。
 * 群里的同事不读取主人的私有会话,仍只展示消息中公开的题目和选项。
 */
export function QuestionCardView({ card, chatId, messageId, agentUserId, time, mobile = false, readOnly = false }: {
  card: QuestionCard
  chatId: string
  messageId: string
  agentUserId: string
  time: ReactNode
  mobile?: boolean
  /** History (an old private chat): the question as it was asked, ❌ answer controls, ❌ a read of the owner's session. */
  readOnly?: boolean
}) {
  const { t } = useTranslation('questions')
  const { user } = useAuth()
  const owner = useAvatarIdentity(card.ownerUserId)
  const ownerName = owner?.display_name || unknownMemberName()
  const { devices } = useDevicesStore()
  const device = devices.find((row) => row.device_id === card.deviceId)
  const addressedToMe = user?.id === card.ownerUserId
  const mine = !readOnly && addressedToMe && Boolean(device)
  const head = addressedToMe ? t(composerCardCopy.question.head, { ns: 'messaging' }) : t('needsOwner', { name: ownerName })
  const read = useTimelineSession(sessionTimelineClient(device?.is_current_device === true), mobile ? 'mobile' : 'desktop', card.deviceId, card.sessionId, mine && !card.settled)
  const settlement = read.timeline.settlements[card.questionId] ?? null
  const label = { agentUserId, time, t }
  if (card.settled) return renderPublishedReceipt({ ...label, head, settled: card.settled, questions: card.questions })
  // The authoritative timeline already carries every question, including cards sent by older hosts.
  // Only the addressee reads that private timeline. Everyone else reads the public question snapshot.
  if (canShowHostQuestion(mine, settlement, read)) {
    return renderHostQuestion({ ...label, card, mobile, settlement, questions: settlement.questions, read })
  }
  if (card.questions?.length) return renderPublicQuestion({ ...label, head, questions: card.questions, mobile, readOnly, ownerName })
  const openable = mine && device?.is_current_device === true && card.options.length === 0
  return renderLegacyQuestion({ ...label, card, chatId, messageId, settlement, mine, openable })
}

type QuestionCardLabel = { agentUserId: string; time: ReactNode; t: TFunction<'questions'> }

function canShowHostQuestion(
  mine: boolean,
  settlement: Settlement | null,
  read: Pick<ReturnType<typeof useTimelineSession>, 'link'>,
): settlement is Settlement & { questions: readonly SettlementQuestion[] } {
  return Boolean(mine && settlement?.questions?.length && (read.link === 'ok' || settlement.state !== 'pending'))
}

function renderPublishedReceipt({ agentUserId, head, time, t, settled, questions }: QuestionCardLabel & {
  head: string
  settled: NonNullable<QuestionCard['settled']>
  questions: QuestionCard['questions']
}) {
  return <div className="question-message-card" data-testid="composer-card" data-card-type="question">
    <div className="question-message-card__head"><AgentHarnessIcon agentId={agentUserId} size={16} /><span>{head}</span><span>{time}</span></div>
    <div className="question-message-card__receipt" data-testid="agent-question-receipt">
      {settled.state === 'discuss' && questions?.length && <p className="question-message-card__state">{t('count', { count: questions.length })}</p>}
      <p className="question-message-card__state">{t(settled.state === 'answered' ? 'answered' : settled.state === 'discuss' ? 'discuss' : 'withdrawn')}</p>
      {settled.state === 'answered' && (questions
        ? <AgentQuestionAnswers questions={questions} answers={settled.answers} />
        : <p className="question-message-card__state">{questionAnsweredText(JSON.stringify(settled.answers))}</p>)}
    </div>
  </div>
}

function readConfirmedQuestionAnswers(settlement: Settlement, questions: readonly SettlementQuestion[]) {
  const answers = settlement.state === 'resolved' ? parseQuestionAnswers(settlement.optionId ? safeAnswerJson(settlement.optionId) : null) : null
  return answers && !questionAnswerError(questions, answers) ? answers : null
}

function renderHostQuestion({ agentUserId, time, t, card, mobile, settlement, questions, read }: QuestionCardLabel & {
  card: QuestionCard
  mobile: boolean
  settlement: Settlement
  questions: readonly SettlementQuestion[]
  read: Pick<ReturnType<typeof useTimelineSession>, 'link' | 'respond'>
}) {
  const completeAnswers = readConfirmedQuestionAnswers(settlement, questions)
  return <div className="question-message-card" data-testid="composer-card" data-card-type="question">
    <div className="question-message-card__head"><AgentHarnessIcon agentId={agentUserId} size={16} /><span>{t(composerCardCopy.question.head, { ns: 'messaging' })}</span><span>{time}</span></div>
    {settlement.state === 'pending'
      ? <AgentQuestionCard scope={`${card.deviceId}:${card.sessionId}`} settlement={settlement} mobile={mobile} embedded unavailable={read.link !== 'ok'}
          onDiscuss={() => read.respond({ itemId: card.questionId, kind: 'question', discuss: true })}
          respond={answers => read.respond({ itemId: card.questionId, kind: 'question', answers })} />
      : <div className="question-message-card__receipt" data-testid="agent-question-receipt">
          {settlement.optionId === 'discuss' && <p className="question-message-card__state">{t('count', { count: questions.length })}</p>}
          <p className="question-message-card__state">{t(settlement.optionId === 'discuss' ? 'discuss' : settlement.state === 'resolved' ? 'answered' : 'withdrawn')}</p>
          {completeAnswers && <AgentQuestionAnswers questions={questions} answers={completeAnswers} />}
          {settlement.state === 'resolved' && settlement.optionId !== 'discuss' && !completeAnswers && <p className="question-message-card__state">{t('answerUnreadable')}</p>}
        </div>}
  </div>
}

function renderPublicQuestion({ agentUserId, head, time, t, questions, mobile, readOnly, ownerName }: QuestionCardLabel & {
  head: string
  questions: readonly SettlementQuestion[]
  mobile: boolean
  readOnly: boolean
  ownerName: string
}) {
  return <div className="question-message-card" data-testid="composer-card" data-card-type="question">
    <div className="question-message-card__head"><AgentHarnessIcon agentId={agentUserId} size={16} /><span>{head}</span><span>{time}</span></div>
    <ReadonlyAgentQuestions questions={questions} mobile={mobile} />
    {!readOnly && <p className="question-message-card__waiting"><AgentMarkGlyph kind="warn" />{t('waitingForOwner', { name: ownerName })}</p>}
  </div>
}

function openLegacyQuestionFromKeyboard(event: KeyboardEvent<HTMLElement>, card: QuestionCard): void {
  if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault()
    void openAgentCardSession(card)
  }
}

function renderLegacyQuestion({ agentUserId, time, t, card, chatId, messageId, settlement, mine, openable }: QuestionCardLabel & {
  card: QuestionCard
  chatId: string
  messageId: string
  settlement: Settlement | null
  mine: boolean
  openable: boolean
}) {
  const interactiveTime = typeof time !== 'string'
  const Root = openable && !interactiveTime ? 'button' : 'div'
  const opensFromKeyboard = openable && interactiveTime
  return (
    <Root
      type={openable ? 'button' : undefined}
      role={opensFromKeyboard ? 'button' : undefined}
      tabIndex={opensFromKeyboard ? 0 : undefined}
      onKeyDown={opensFromKeyboard ? event => openLegacyQuestionFromKeyboard(event, card) : undefined}
      data-openable={openable || undefined}
      data-testid="composer-card"
      data-card-type="question"
      title={openable ? t('message.agentCard.open', { ns: 'messaging' }) : undefined}
      onClick={openable ? () => openAgentCardSession(card) : undefined}
      className="box-border flex w-[300px] max-w-full flex-col gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-primary)] p-3 text-left data-[openable]:cursor-pointer data-[openable]:hover:border-[var(--border-strong)]"
    >
      <span className="flex h-6 items-center gap-2">
        <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-[var(--radius-document)] border border-[var(--border)]">
          <AgentHarnessIcon agentId={agentUserId} size={13} />
        </span>
        <span className="text-[length:var(--font-body)] font-semibold">{t(composerCardCopy.question.head, { ns: 'messaging' })}</span>
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{time}</span>
      </span>
      <span className="line-clamp-6 whitespace-pre-wrap break-words text-[length:var(--font-prose)] leading-[var(--lh-prose)]">{card.text}</span>
      {card.options.length > 0 && <QuestionCardOptions card={card} chatId={chatId} messageId={messageId} answerable={mine && settlement?.state === 'pending'} />}
      {mine && <QuestionCardState settlement={settlement} inSession={card.options.length === 0} />}
    </Root>
  )
}

/** Public wording only: no private timeline, answer controls or inferred end state. */
function ReadonlyAgentQuestions({ questions, mobile }: { questions: readonly SettlementQuestion[]; mobile: boolean }) {
  const { t } = useTranslation('questions')
  return <div className="agent-question-card" data-embedded="true" data-readonly="true" data-mobile={mobile || undefined} data-testid="question-card-readonly">
    <div className="agent-question-card__head"><span>{t('count', { count: questions.length })}</span></div>
    {questions.map((question, index) => <div className="agent-question-card__readonly-question" key={index}>
      <div className="agent-question-card__step"><span>{question.header}</span><span>{t(question.multiSelect ? 'multiSelect' : 'singleSelect')}</span></div>
      <div className="agent-question-card__question"><Markdown trust="chat" content={question.question} /></div>
      <div className="agent-question-card__options">
        {question.options.map(option => <div className="agent-question-card__option" key={option.optionId}>
          <span className="agent-question-card__label">{option.name}</span>{option.description && <span className="agent-question-card__detail">{option.description}</span>}
        </div>)}
        <div className="agent-question-card__option"><span className="agent-question-card__label">{t('other')}</span></div>
      </div>
    </div>)}
  </div>
}

function QuestionCardOptions({ card, chatId, messageId, answerable }: { card: QuestionCard; chatId: string; messageId: string; answerable: boolean }) {
  const { sendMessageToChat } = useChatStore('sendMessageToChat')
  const [sending, setSending] = useState(false)
  const pick = (option: string) => {
    setSending(true)
    void sendMessageToChat(chatId, option, { replyToMessageId: messageId }).finally(() => setSending(false))
  }
  return (
    <span className="flex flex-wrap gap-1">
      {card.options.map((option) => (
        <Button key={option} variant="secondary" size="sm" disabled={!answerable || sending} onClick={() => pick(option)}>{option}</Button>
      ))}
    </span>
  )
}

/** 一行状态:待你回答 = 需要你的三角(AgentMarkGlyph,同头像角);答了 =「已回答：X」;收回了 = 这次提问已结束。 */
function QuestionCardState({ settlement, inSession }: { settlement: Settlement | null; inSession: boolean }) {
  const { t } = useTranslation('questions')
  if (!settlement) return null
  if (settlement.state === 'pending') {
    return (
      <span className="flex h-5 items-center gap-2 text-[length:var(--font-caption)] text-[var(--muted-fg)]">
        <AgentMarkGlyph kind="warn" className="mx-[3px]" />
        {inSession ? t('message.agentCard.questionInSession', { ns: 'messaging' }) : t('waiting')}
      </span>
    )
  }
  const answered = settlement.state === 'resolved' ? questionAnsweredText(settlement.optionId) : ''
  return (
    <span className="truncate text-[length:var(--font-caption)] text-[var(--muted-fg)]">
      {answered ? t('message.agentCard.questionAnswered', { ns: 'messaging', answer: answered }) : t('withdrawn')}
    </span>
  )
}

function safeAnswerJson(value: string): unknown {
  try { return JSON.parse(value) } catch { return null }
}
