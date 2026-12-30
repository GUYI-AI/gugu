import { useTranslation } from 'react-i18next'
import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { useRosterReview } from '@/lib/rosterChanges'
import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import { readArchivedGroups, subscribeArchivedGroups } from '@/lib/archivedGroupsRead'
import { useChatStore } from '@/store/chatContext'
import { useContactsStore } from '@/store/contactsContext'
import { rendererLogger } from '@/lib/log'
import { useGroupMemberships } from '../../contacts/groupMemberships'
import { ReadFailed } from '../../ui/ReadFailed'
import { Avatar } from '../../Avatar'
import { Button } from '../../ui/Button'
import { AskSheet, AskText } from '../../ui/Ask'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import type { GroupAgentRow } from '../chatList/groupAgentRows'
import type { BatchModelAgent, BatchModelChoice } from './batchAgentModels'

const log = rendererLogger('chat/model-review')

export type ModelChange = {
  targets: readonly BatchModelAgent[]
  choice: BatchModelChoice
  apply: () => Promise<void>
}

function ReviewRow({ agent, row, otherGroups }: {
  agent: BatchModelAgent
  row?: GroupAgentRow
  otherGroups: readonly string[]
}) {
  const { t } = useTranslation('messaging')
  const identity = useAvatarIdentity(agent.id)
  const name = row?.title ?? agent.name
  return <li className="flex items-center gap-3 py-2">
    <Avatar name={name} seed={agent.id} avatarUrl={identity?.avatar} size={32} isAgent />
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="truncate font-medium text-[var(--fg)]" title={name}>{name}</span>
        {row && <span className="ms-auto max-w-[48%] truncate text-[length:var(--font-caption)] text-[var(--muted-fg)]">{row.home.name}</span>}
      </div>
      {otherGroups.length > 0 && <div className="mt-0.5 text-[length:var(--font-caption)] leading-relaxed break-words text-[var(--text-secondary)]">
        {t('chatList.modelOtherGroups', { groups: otherGroups.join(t('chatList.nameSeparator')) })}
      </div>}
    </div>
  </li>
}

function useReviewScope() {
  const { groupChats, groupChatsStatus } = useContactsStore()
  const { refreshChats } = useChatStore('refreshChats')
  const archived = useSyncExternalStore(subscribeArchivedGroups, readArchivedGroups)
  const active = groupChats.filter(group => !archived.has(group.id))
  const memberships = useGroupMemberships(active)
  const receipt = useRosterReview(active.map(group => group.id))
  const retry = () => {
    if (groupChatsStatus === 'error' || receipt.listFailed) {
      void refreshChats().catch(error => log.error({ error }, 'group list retry failed'))
    }
    receipt.retry()
  }
  const failed = memberships.state === 'error' || receipt.failed
  const revision = memberships.state === 'ready' ? receipt.revision : null
  // A changed, already reviewed scope requires a fresh decision. The first complete reading needs only one click.
  const [seen, setSeen] = useState<string | null>(null)
  useLayoutEffect(() => { if (seen === null && revision !== null) setSeen(revision) }, [seen, revision])
  return { memberships, retry, failed, revision, changed: revision !== null && seen !== revision,
    accept: () => {
      if (revision === null || !receipt.matches()) return false
      if (seen === revision) return true
      setSeen(revision)
      return false
    } }
}

export function ModelChangeReview({ change, scope, available, onClose }: {
  change: ModelChange
  scope: ReadonlyMap<string, GroupAgentRow>
  available: readonly { id: string }[]
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  const ids = new Set(available.map(a => a.id))
  const stale = change.targets.some(a => !ids.has(a.id))
  const count = change.targets.length
  const check = useReviewScope()
  const blocked = stale || check.revision === null
  const confirm = () => {
    if (blocked || !check.accept()) return
    onClose()
    void change.apply()
  }
  return (
    <AskSheet onClose={onClose} testId="group-model-review" title={t('chatList.modelReview')}
      actions={<>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        {/* A click begun on one version must never acknowledge a different one, even during capture. */}
        <Button key={check.revision} variant="primary" disabled={blocked} onClick={confirm}>
          {check.changed ? t('chatList.reviewNewGroups') : t('chatList.applyModelCount', { count })}
        </Button>
      </>}>
      <AskText tone={stale ? 'warn' : undefined}>
        {stale ? t('chatList.modelSelectionChanged') : t('chatList.modelReviewText', { count, model: change.choice.name })}
      </AskText>
      {!stale && !check.failed && !check.revision && <AskText role="status">{t('chatList.modelCheckingGroups')}</AskText>}
      {!stale && check.failed && <ReadFailed kind="block" message={t('chatList.modelGroupsIncomplete')} onRetry={check.retry} />}
      {!stale && check.changed && <AskText role="status">{t('chatList.modelGroupsChanged')}</AskText>}
      <ul className="divide-y divide-[var(--border)]">
        {change.targets.map(agent => {
          const row = scope.get(agent.id)
          const otherGroups = check.memberships.all(agent.id).filter(group => group.id !== row?.home.chatId).map(groupDisplayName)
          return <ReviewRow key={agent.id} agent={agent} row={row} otherGroups={otherGroups} />
        })}
      </ul>
    </AskSheet>
  )
}
