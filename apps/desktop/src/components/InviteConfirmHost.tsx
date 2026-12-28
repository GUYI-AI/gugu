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
  const { action, groupName, ownAgents, othersAgents, sandboxed, settle } = question
  const born = action === 'agent' || action === 'bot'
  const verb = born ? 'create' : action
  // What is new and not sandboxed is what gets said; otherwise the agents already there.
  const unsandboxedNew = born && !sandboxed
  const own = ownAgents[0] && (ownAgents.length === 1 ? t('group.inviteConfirm.own', { name: ownAgents[0].name })
    : t('group.inviteConfirm.owns', { name: ownAgents[0].name, total: ownAgents.length }))
  const who = unsandboxedNew ? t(`group.inviteConfirm.new.${action}`)
    : own && othersAgents ? t('group.inviteConfirm.ownAndOthers', { own })
    : own ?? t('group.inviteConfirm.others')
  const several = !born && ownAgents.length + (othersAgents ? 1 : 0) > 1
  // 「创建后…它」 reads as the agent being created: with that one sandboxed, the sentence stops at who is not.
  const then = born && sandboxed ? '' : t(`group.inviteConfirm.then.${verb}.${several ? 'many' : 'one'}`)
  return (
    <AskSheet onClose={() => settle(false)} testId="invite-confirm" zIndex="var(--z-settings-modal)"
      title={t(`group.inviteConfirm.title.${action}`, { group: groupName })}
      actions={<>
        <Button onClick={() => settle(false)}>{t('common.cancel')}</Button>
        <Button variant="primary" data-testid="invite-confirm-go" onClick={() => settle(true)}>
          {t(`group.inviteConfirm.go.${verb}`)}
        </Button>
      </>}>
      <AskText>{then ? t('group.inviteConfirm.body', { who, then }) : who}</AskText>
    </AskSheet>
  )
}
