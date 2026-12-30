import { useTranslation } from 'react-i18next'
import { Avatar } from '../../Avatar'
import { Button } from '../../ui/Button'
import { AskSheet, AskText } from '../../ui/Ask'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import type { GroupAgentRow } from '../chatList/groupAgentRows'
import type { BatchModelAgent, BatchModelChoice } from './batchAgentModels'

export type ModelChange = {
  targets: readonly BatchModelAgent[]
  choice: BatchModelChoice
  apply: () => Promise<void>
}

function ReviewRow({ agent, row }: { agent: BatchModelAgent; row?: GroupAgentRow }) {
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
      {row && row.otherGroups.length > 0 && <div className="mt-0.5 text-[length:var(--font-caption)] leading-relaxed break-words text-[var(--text-secondary)]">
        {t('chatList.modelOtherGroups', { groups: row.otherGroups.join(t('chatList.nameSeparator')) })}
      </div>}
    </div>
  </li>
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
  return (
    <AskSheet onClose={onClose} testId="group-model-review" title={t('chatList.modelReview')}
      actions={<>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={stale} onClick={() => { onClose(); void change.apply() }}>
          {t('chatList.applyModelCount', { count })}
        </Button>
      </>}>
      <AskText tone={stale ? 'warn' : undefined}>
        {stale ? t('chatList.modelSelectionChanged') : t('chatList.modelReviewText', { count, model: change.choice.name })}
      </AskText>
      <ul className="divide-y divide-[var(--border)]">
        {change.targets.map(agent => <ReviewRow key={agent.id} agent={agent} row={scope.get(agent.id)} />)}
      </ul>
    </AskSheet>
  )
}
