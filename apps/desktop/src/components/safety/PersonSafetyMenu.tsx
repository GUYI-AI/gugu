import { useTranslation } from 'react-i18next'
import { DropdownMenu, MenuItem } from '../ui/Menu'
import { useToast } from '../toastContext'
import { MoreHorizontal } from '@/lib/icons'
import { confirmDanger } from '@/lib/confirmDanger'
import { useReplica, valueOf } from '@/lib/replica'
import { messageForUser } from '@/lib/userFacingError'
import { myBlocks, setBlocked } from '@/lib/safety/safety'
import { useAuth } from '@/store/auth'
import { openReport } from './reportRequest'
import '@/i18n/registerSafetyCatalog'

export type SafetyPerson = { id: string; name: string; ownerUserId?: string | null }

/** What I may do about somebody else: the one menu of every profile (a person's or an agent's). Nothing on my own. */
export function PersonSafetyMenu({ person, className }: { person: SafetyPerson; className?: string }) {
  const { t } = useTranslation('safety')
  const { toast } = useToast()
  const { user } = useAuth()
  const blocks = valueOf(useReplica(myBlocks, user ? [] : null))
  if (!user || person.id === user.id || person.ownerUserId === user.id) return null
  const blocked = blocks?.some((block) => block.user_id === person.id)
  const change = async (next: boolean) => {
    if (next && !await confirmDanger({ title: t('blockTitle', { name: person.name }), description: t('blockBody'), confirmLabel: t('block') })) return
    try { await setBlocked(user.id, person.id, next) } catch (error) { toast(messageForUser(error), 'error') }
  }
  return (
    <div className={className}>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger className="gg-icon-btn gg-ghost window-no-drag-region" data-size="sm" data-testid="person-safety-menu" aria-label={t('more')} title={t('more')}>
          <MoreHorizontal />
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" side="bottom" aria-label={t('more')}>
          {blocked === undefined ? null : (
            <MenuItem data-testid="person-block" onClick={() => { void change(!blocked) }}>{blocked ? t('unblock') : t('block')}</MenuItem>
          )}
          <MenuItem data-testid="person-report" onClick={() => openReport({ kind: 'user', id: person.id, name: person.name })}>{t('report')}</MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </div>
  )
}
