import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { FriendRequest } from '@gugu/core/shared/types/contacts'
import type { TFunction } from 'i18next'
import type { ManagedGroupJoinRequest } from './groups/groupJoinRequestRow'
import type { GroupInvitation } from './groups/groupInvitations'
import type { RequestNotification } from './notification-center'

/** The bell's line for each request of 「新的请求」: who asks, what, and once decided the outcome (the panel's words). */

const at = (createdAt: string | null | undefined) => Date.parse(createdAt ?? '') || 0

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
    key: `group-join-request:${row.id}`,
    at: at(row.created_at),
    title: identityName(row.requester_user_id) ?? row.requester_name ?? t('groupJoinRequests.title'),
    from: { id: row.requester_user_id, isAgent: row.requester_type === 'agent' },
    detail: context,
    outcome: decided === null ? null : [decided, group].filter(Boolean).join(' · '),
  }
}

/** A friend request someone sent me (or my Agent): the sender, and what they ask (their note is read on its page). */
export function receivedFriendRequestNotification(
  request: FriendRequest,
  identity: (id: string) => { display_name?: string | null; type?: string | null } | undefined,
  t: TFunction<'contacts'>,
): RequestNotification {
  const sender = identity(request.sender_id), receiver = identity(request.receiver_id)
  const context = receiver?.type === 'agent'
    ? t('friendRequests.addAgent', { name: receiver.display_name })
    : sender?.type === 'agent' ? t('friendRequests.agentJoin') : t('friendRequests.wantsContact')
  return {
    key: `friend-request:${request.id}`,
    at: at(request.created_at),
    title: sender?.display_name ?? t('friendRequests.title'),
    from: { id: request.sender_id, isAgent: sender?.type === 'agent' },
    detail: context,
    outcome: request.status === 'pending' ? null : t(request.status === 'accepted' ? 'friendRequests.statusAdded' : 'friendRequests.statusIgnored'),
  }
}

/** An invitation into a group: who invites (the line's name), and who is asked into which group. */
export function groupInvitationNotification(invitation: GroupInvitation, groupAlias: string | null | undefined, t: TFunction<'contacts'>): RequestNotification {
  const group = groupDisplayName({ name: invitation.group_name, alias: groupAlias })
  // Who would join is always said (@@@GroupInvitationsPanel): an Agent brings its owner in with it when they are not there.
  const invited = invitation.invitee_type === 'agent'
    ? t(invitation.owner_will_join ? 'groupInvitations.bellYouAndAgent' : 'groupInvitations.bellAgent', { agent: invitation.invitee_name, group })
    : t('groupInvitations.bellYou', { group })
  const decided = invitation.status === 'pending' ? null : t(invitation.status === 'accepted' ? 'groupJoinRequests.statusAccepted' : 'groupJoinRequests.statusRejected')
  return {
    key: `group-invitation:${invitation.id}`,
    at: at(invitation.created_at),
    title: invitation.inviter_name,
    from: { id: invitation.inviter_user_id, isAgent: invitation.inviter_type === 'agent' },
    detail: invited,
    outcome: decided === null ? null : [decided, group].filter(Boolean).join(' · '),
  }
}
