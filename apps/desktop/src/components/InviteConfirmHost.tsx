import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { shownInviteQuestion, subscribeInviteQuestion, type InviteQuestion } from '../lib/groups/inviteConfirm'
import { InRequestWindow } from './InRequestWindow'
import { AskSheet, AskText } from './ui/Ask'
import { Button } from './ui/Button'

/** The one place the sandbox rule asks (@@@invite-confirm), in the window and over the page the addition was started from. */
export function InviteConfirmHost() {
  const question = useSyncExternalStore(subscribeInviteQuestion, shownInviteQuestion)
  return question ? <InRequestWindow><InviteConfirm question={question} /></InRequestWindow> : null
}

function InviteConfirm({ question }: { question: InviteQuestion }) {
  const { t } = useTranslation('messaging')
  const { action, groupName, ownAgents, othersAgents, settle } = question
  const born = action === 'agent' || action === 'bot'
  const verb = born ? 'create' : action
  const own = ownAgents[0] && (ownAgents.length === 1 ? t('group.inviteConfirm.own', { name: ownAgents[0].name })
    : t('group.inviteConfirm.owns', { name: ownAgents[0].name, total: ownAgents.length }))
  // Something being created is what gets said; otherwise the agents already there.
  const who = born ? t(`group.inviteConfirm.new.${action}`)
    : own && othersAgents ? t('group.inviteConfirm.ownAndOthers', { own })
    : own ?? t('group.inviteConfirm.others')
  const several = !born && ownAgents.length + (othersAgents ? 1 : 0) > 1
  const then = t(`group.inviteConfirm.then.${verb}.${several ? 'many' : 'one'}`)
  return (
    <AskSheet onClose={() => settle(false)} testId="invite-confirm" zIndex="var(--z-settings-modal)"
      title={t(`group.inviteConfirm.title.${action}`, { group: groupName })}
      actions={<>
        <Button onClick={() => settle(false)}>{t('common.cancel')}</Button>
        <Button variant="primary" data-testid="invite-confirm-go" onClick={() => settle(true)}>
          {t(`group.inviteConfirm.go.${verb}`)}
        </Button>
      </>}>
      <AskText>{t('group.inviteConfirm.body', { who, then })}</AskText>
    </AskSheet>
  )
}
