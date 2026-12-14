import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { TFunction } from 'i18next'
import type { ManagedGroupJoinRequest } from './groupJoinRequestRow'
import type { RequestNotification } from '../notification-center'

export function managedJoinNotification(
  row: ManagedGroupJoinRequest,
  identityName: (id: string) => string | undefined,
  groupAlias: string | null | undefined,
  t: TFunction<'contacts'>,
): RequestNotification {
  const group = groupDisplayName({ ...row.group, alias: groupAlias })
  const owner = row.requester_type === 'agent' && row.requested_by_user_id ? identityName(row.requested_by_user_id) : undefined
  const context = owner ? t('groupJoinRequests.agentRequestedBy', { owner, group }) : t('groupJoinRequests.wantsToJoin', { group })
  const decided = row.status === 'pending' ? null : t(row.status === 'accepted' ? 'groupJoinRequests.statusAccepted' : 'groupJoinRequests.statusRejected')
  return {
    requestId: row.id,
    at: Date.parse(row.created_at ?? '') || 0,
    title: identityName(row.requester_user_id) ?? row.requester_name ?? t('groupJoinRequests.title'),
    detail: context,
    outcome: decided === null ? null : [decided, group].filter(Boolean).join(' · '),
    tab: 'g',
  }
}
