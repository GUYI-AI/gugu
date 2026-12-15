import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { FriendRequest } from '@gugu/core/shared/types/contacts'
import type { TFunction } from 'i18next'
import type { ManagedGroupJoinRequest } from './groups/groupJoinRequestRow'
import type { GroupInvitation } from './groups/groupInvitations'
import type { RequestNotification } from './notification-center'
import { isGroupInvitationNote } from '@gugu/core/cloud/groupChat'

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
    tab: 'g',
    at: at(row.created_at),
    title: identityName(row.requester_user_id) ?? row.requester_name ?? t('groupJoinRequests.title'),
    detail: context,
    outcome: decided === null ? null : [decided, group].filter(Boolean).join(' · '),
  }
}

/** A friend request someone sent me (or my Agent): the sender, and their note or what they ask. */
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
    // The panel's own split (@@@1944): an Agent on either side is the 智能体 tab.
    tab: sender?.type === 'agent' || receiver?.type === 'agent' ? 'a' : 'f',
    at: at(request.created_at),
    title: sender?.display_name ?? t('friendRequests.title'),
    detail: request.message?.trim() || context,
    outcome: request.status === 'pending' ? null : t(request.status === 'accepted' ? 'friendRequests.statusAdded' : 'friendRequests.statusIgnored'),
  }
}

/** An invitation into a group: who invites, into which group, and their note. */
export function groupInvitationNotification(invitation: GroupInvitation, groupAlias: string | null | undefined, t: TFunction<'contacts'>): RequestNotification {
  const group = groupDisplayName({ name: invitation.group_name, alias: groupAlias })
  const invited = t(invitation.inviter_type === 'agent' ? 'groupInvitations.invitedBy' : 'groupInvitations.invitedByHuman',
    { inviter: invitation.inviter_name, owner: invitation.inviter_owner_name, group })
  const note = isGroupInvitationNote(invitation.message) ? null : invitation.message?.trim() || null
  const decided = invitation.status === 'pending' ? null : t(invitation.status === 'accepted' ? 'groupJoinRequests.statusAccepted' : 'groupJoinRequests.statusRejected')
  return {
    key: `group-invitation:${invitation.id}`,
    tab: 'g',
    at: at(invitation.created_at),
    title: invitation.inviter_name,
    detail: [invited, note].filter(Boolean).join(' · '),
    outcome: decided === null ? null : [decided, group].filter(Boolean).join(' · '),
  }
}
