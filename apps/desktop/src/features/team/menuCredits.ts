import { useTranslation } from 'react-i18next'
import { useReplica } from '@/lib/replica'
import { formatCredits } from '@/lib/billing/spendingPowerCopy'
import { useTeamSession } from './context'
import { teamDirectoryPage } from './replicas'

/**
 * The account menu's credits for a team account: the team's pool (the directory's first page, shared with the team page;
 * read while the menu is open), my month against my cap when I have one, and where to look further. Null when personal.
 * `balance` is undefined while reading and null when unreadable.
 */
export function useTeamMenuCredits(open: boolean) {
  const { t } = useTranslation('team'), session = useTeamSession(), context = session.context
  const ready = session.status === 'ready' && context ? context : null
  const directory = useReplica(teamDirectoryPage, open && ready ? [ready.team_id, ready.membership_revision, ready.role, '', null] : null)
  if (session.status === 'personal') return null
  const admin = context?.role !== 'member'
  return { label: t('teamCredits'), action: t(admin ? 'title' : 'viewUsage'), section: admin ? 'team' : 'usage',
    balance: directory.state === 'value' ? formatCredits(directory.value.team_balance_credits) : directory.state === 'unknown' ? undefined : null,
    note: context && context.cap_credits !== null ? t('myMonth', { used: formatCredits(context.used_credits), cap: formatCredits(context.cap_credits) }) : null }
}
