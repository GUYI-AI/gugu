import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useReplicaPages } from '@/lib/replicaPages'
import { IconButton } from '@/components/ui/IconButton'
import { DropdownMenu, MenuItem, MenuSeparator } from '@/components/ui/Menu'
import { MoreHorizontal } from '@/lib/icons'
import { teamMembersPage } from './replicas'
import { useTeamApi, useTeamSession } from './context'
import { teamErrorCopy } from './copy'
import { TeamDialog, TeamReadingState } from './TeamPrimitives'
import { TeamDisableDialog, TeamEmailDialog, TeamInviteDialog, TeamRevokeInvitationDialog } from './TeamMemberCommands'
import { useTeamCommandKey } from './operations'
import { useTeamDisableIntent } from './disableIntents'
import type { TeamMember } from '../../session/shared/team/types'

export type TeamMemberCommand = 'email' | 'disable' | 'resend' | 'revoke'

/** A member row's ⋯: what this administrator may do to this member, as one menu. Email, disable, resend and revoke open their dialogs. */
export function TeamMemberMenu({ member, onCap, onCommand, onChanged, onError, capLocator, capOnly = false }: {
  member: Pick<TeamMember, 'id' | 'name' | 'role' | 'state' | 'revision'>; capOnly?: boolean; capLocator?: string
  onCap?: (trigger: HTMLButtonElement | null) => void; onCommand: (action: TeamMemberCommand) => void
  onChanged: () => Promise<void>; onError: (message: string) => void
}) {
  const { t } = useTranslation('team'), session = useTeamSession(), api = useTeamApi(), key = useTeamCommandKey()
  const capTrigger = useRef<HTMLButtonElement>(null)
  const intent = useTeamDisableIntent(member.id), role = session.context?.role, active = member.state === 'active'
  const canManage = !capOnly && member.role !== 'superadmin' && (role === 'superadmin' || (role === 'admin' && member.role === 'member'))
  const canRole = !capOnly && active && role === 'superadmin' && member.role !== 'superadmin' && !intent.pending
  const canEmail = active && canManage && !intent.pending, canRestore = canManage && member.state === 'disabled' && !intent.pending
  const canDisable = canManage && (intent.pending || active), invited = canManage && member.state === 'invited'
  const above = Boolean(onCap) || canRole || canEmail || canRestore || invited
  async function update(action: 'role' | 'restore') {
    onError('')
    const command = { action, id: member.id, revision: member.revision, role: member.role === 'admin' ? 'member' as const : 'admin' as const }
    try {
      if (action === 'role') await api.setRole(member.id, command.role, member.revision, key(command))
      else await api.restore(member.id, member.revision, key(command))
      await onChanged()
    } catch (cause) { onError(teamErrorCopy(cause, t)) }
  }
  if (!above && !canDisable) return null
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger render={<IconButton ref={capTrigger} size="sm" aria-label={capLocator ? t('capManageLocated', { name: member.name, locator: capLocator }) : t('manageMember', { name: member.name })}><MoreHorizontal /></IconButton>} />
    <DropdownMenu.Content>
      {onCap && <MenuItem onClick={() => onCap(capTrigger.current)}>{t('setCap')}</MenuItem>}
      {canRole && <MenuItem onClick={() => { void update('role') }}>{t(member.role === 'admin' ? 'revokeAdmin' : 'appointAdmin')}</MenuItem>}
      {canEmail && <MenuItem onClick={() => onCommand('email')}>{t('changeLoginEmail')}</MenuItem>}
      {canRestore && <MenuItem onClick={() => { void update('restore') }}>{t('restore')}</MenuItem>}
      {invited && <MenuItem onClick={() => onCommand('resend')}>{t('resendInvitation')}</MenuItem>}
      {invited && <MenuItem danger onClick={() => onCommand('revoke')}>{t('revokeInvitation')}</MenuItem>}
      {canDisable && <>{above && <MenuSeparator />}<MenuItem danger onClick={() => onCommand('disable')}>{t(intent.pending ? 'checkDisable' : 'disable')}</MenuItem></>}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
}

/** The dialog a menu command opens. Disabling hands work to one of the team's active members, read once it opens. */
export function TeamMemberCommandDialog({ member, action, onClose, onChanged }: {
  member: TeamMember; action: TeamMemberCommand; onClose: () => void; onChanged: () => Promise<void>
}) {
  const { t } = useTranslation('team'), session = useTeamSession()
  const candidates = useReplicaPages(teamMembersPage,
    action === 'disable' && session.context ? [session.context.team_id, 'active' as const] : null, page => page.next_cursor)
  if (action === 'email') return <TeamEmailDialog member={member} onClose={onClose} onSaved={onChanged} />
  if (action === 'resend') return <TeamInviteDialog resend={member} onClose={onClose} onSaved={onChanged} />
  if (action === 'revoke') return <TeamRevokeInvitationDialog member={member} onClose={onClose} onSaved={onChanged} />
  if (candidates.first.state !== 'value') return <TeamDialog title={t('disable')} onClose={onClose}>
    <TeamReadingState reading={candidates.first} />
  </TeamDialog>
  return <TeamDisableDialog member={member} candidates={candidates.pages.flatMap(page => page.members)}
    onMore={candidates.more ?? undefined} loadingMore={candidates.loadingMore} onClose={onClose} onSaved={onChanged} />
}
