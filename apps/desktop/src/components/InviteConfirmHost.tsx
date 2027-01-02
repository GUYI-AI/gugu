import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { shownInviteQuestion, subscribeInviteQuestion, type InviteQuestion } from '../lib/groups/inviteConfirm'
import { InRequestWindow } from './InRequestWindow'
import { AskSheet, AskText } from './ui/Ask'
import { Button } from './ui/Button'
import { useKnownBots } from './chat/useGroupBots'

/** The one place the sandbox rule asks (@@@invite-confirm), in the window and over the page the addition was started from. */
export function InviteConfirmHost() {
  const question = useSyncExternalStore(subscribeInviteQuestion, shownInviteQuestion)
  return question ? <InRequestWindow><InviteConfirm question={question} /></InRequestWindow> : null
}

function InviteConfirm({ question }: { question: InviteQuestion }) {
  const { t } = useTranslation('messaging')
  const { action, groupName, droppedAgent, settle } = question
  const { ownAgents, othersAgents } = question.answer === 'confirm' ? question : { ownAgents: [], othersAgents: false }
  const bots = useKnownBots()
  const born = action === 'agent'
  const verb = born ? 'create' : action
  // A bot runs elsewhere: what is true of an agent on a computer is not true of it, invited or already in the group.
  const agents = ownAgents.filter((agent) => !bots.has(agent.id))
  const ofAgents = agents[0] && (agents.length === 1 ? t('group.inviteConfirm.own', { name: agents[0].name })
    : t('group.inviteConfirm.owns', { name: agents[0].name, total: agents.length }))
  const ofBots = agents.length < ownAgents.length ? t('group.inviteConfirm.new.bot') : undefined
  const own = ofAgents && ofBots ? t('group.inviteConfirm.body', { who: ofAgents, then: ofBots }) : ofAgents ?? ofBots
  // Something being created is what gets said; otherwise the agents already there.
  const who = born ? t(`group.inviteConfirm.new.${action}`)
    : own && othersAgents ? t('group.inviteConfirm.ownAndOthers', { own })
    : own ?? t('group.inviteConfirm.others')
  const several = !born && ownAgents.length + (othersAgents ? 1 : 0) > 1
  const then = t(`group.inviteConfirm.then.${verb}.${several ? 'many' : 'one'}`)
  return (
    <AskSheet onClose={() => settle(false)} testId="invite-confirm" zIndex="var(--z-settings-modal)"
      title={droppedAgent ? t('group.inviteConfirm.drop', { agent: droppedAgent, group: groupName }) : t(`group.inviteConfirm.title.${action}`, { group: groupName })}
      actions={<>
        <Button onClick={() => settle(false)}>{t('common.cancel')}</Button>
        <Button variant="primary" data-testid="invite-confirm-go" onClick={() => settle(true)}>
          {t(`group.inviteConfirm.go.${verb}`)}
        </Button>
      </>}>
      {question.answer === 'confirm' && <AskText>{t('group.inviteConfirm.body', { who, then })}</AskText>}
    </AskSheet>
  )
}
