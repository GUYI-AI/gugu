import { useTranslation } from 'react-i18next'
import { Avatar } from '../../Avatar'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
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
    <div className="min-w-0">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="truncate font-medium" title={name}>{name}</span>
        {row && <span className="truncate text-xs text-[var(--muted-fg)]">{row.home.name}</span>}
      </div>
      {row && row.otherGroups.length > 0 && <div className="text-xs leading-relaxed break-words text-[var(--text-secondary)]">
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
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Backdrop />
      <Dialog.Viewport>
        <Dialog.Surface className="max-h-[80vh] max-w-[400px]" data-testid="group-model-review">
          <Dialog.Header closeLabel={t('common.cancel')}><Dialog.Title>{t('chatList.modelReview')}</Dialog.Title></Dialog.Header>
          <Dialog.Description className="px-5 pt-2 pb-3 break-words">
            {stale ? t('chatList.modelSelectionChanged') : t('chatList.modelReviewText', { count, model: change.choice.name })}
          </Dialog.Description>
          <ul className="mx-5 min-h-0 divide-y divide-[var(--border)] overflow-y-auto border-y border-[var(--border)] py-1">
            {change.targets.map(agent => <ReviewRow key={agent.id} agent={agent} row={scope.get(agent.id)} />)}
          </ul>
          <div className="flex shrink-0 justify-end gap-2 px-5 py-4">
            <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" disabled={stale} onClick={() => { onClose(); void change.apply() }}>
              {t('chatList.applyModelCount', { count })}
            </Button>
          </div>
        </Dialog.Surface>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}
