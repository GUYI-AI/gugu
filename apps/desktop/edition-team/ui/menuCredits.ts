import { useTranslation } from 'react-i18next'
import { useReplica } from '@gugu/edition-api/lib/replica'
import { formatCredits } from '@gugu/edition-api/lib/billing/spendingPowerCopy'
import { useTeamSession } from './context'
import { teamDirectoryPage } from './replicas'

/**
 * The account menu's credits for a team account: the team's pool (a single directory row's response envelope;
 * read while the menu is open), my month against my cap when I have one, and where to look further. Null when personal.
 * `balance` is undefined while reading and null when unreadable.
 */
export function useTeamMenuCredits(open: boolean) {
  const { t } = useTranslation('team'), session = useTeamSession(), context = session.context
  const ready = session.status === 'ready' && context ? context : null
  const directory = useReplica(teamDirectoryPage, open && ready ? [ready.team_id, ready.membership_revision, ready.role] : null)
  if (session.status === 'personal') return null
  return { label: t('teamCredits'),
    balance: directory.state === 'value' ? formatCredits(directory.value.team_balance_credits) : directory.state === 'unknown' ? undefined : null,
    note: context && context.cap_credits !== null ? t('myMonth', { used: formatCredits(context.used_credits), cap: formatCredits(context.cap_credits) }) : null }
}
