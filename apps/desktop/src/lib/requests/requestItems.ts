import type { TFunction } from 'i18next'
import { isGroupInvitationNote } from '@gugu/core/cloud/groupChat'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { AcceptFriendRequestResult, ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import type { EditionRequest } from '@gugu/edition-api/contract/renderer'
import { chatService } from '../chat'
import { AUTOMATION_TEST_IDS } from '../automationDom'
import { shownAs } from '../contactDisplayName'
import { decideGroupInvitation, invitationAsICallThem, invitationFailure, type GroupInvitation } from '../groupInvitations'
import type { ManagedGroupJoinRequest } from '../groupJoinRequests'
import type { RequestNotification } from '../notification-center'
import { friendRequestStatusKey, type FriendRequestEntry } from '../requestHistory'
import { groupInvitationNotification, managedJoinNotification, receivedFriendRequestNotification } from '../requestNotificationModel'
import { messageForUser } from '../userFacingError'

/**
 * @@@request-items - everything 「新的请求」 holds is one kind of item: the page, its count, the bell and the bell's buttons
 * read only this, and no surface asks which source an item came from. A new source is one mapping here, plus its entry
 * in the store's two lists of what could not be read (store/contacts.tsx: `requestFailures` and the bell's `unread`).
 */
export type RequestSource = 'friend-request' | 'group-join-request' | 'group-invitation' | 'edition-request'

type RequestPeer = Pick<ContactUser, 'id' | 'display_name' | 'avatar' | 'gugu_number' | 'type'>

export interface RequestAction {
  label: string
  /** Answers it and reads its source again. A group it made is the place to go from the page. */
  run: () => Promise<ContactGroupChat | void>
  data?: Record<string, string>
}

export interface RequestItem {
  source: RequestSource
  /** Only human-to-human requests create a friendship. */
  addsFriend?: boolean
  /** `<source>:<id>`: the same key on the page and in the bell (the bell keeps its read mark under it). */
  key: string
  createdAt: string | null
  /** Waits for my answer: what the badge counts. */
  pending: boolean
  /** Who asked; null while their profile is not read. */
  person: { name: string; avatarUrl?: string | null; seed: string; isAgent: boolean } | null
  name: string
  /** The row's second line. */
  line: string
  /** The grey word in place of the buttons once there is nothing to answer. */
  status: string | null
  /** What opening the row shows; null: nothing to show yet. */
  detail: { peer: RequestPeer; context: string; message: string | null } | null
  accept: RequestAction
  reject?: RequestAction
  /** A refused answer, in words. */
  failure: (cause: unknown) => string
  /** Its line in the bell; null: not listed there (a request I sent). */
  bell: Omit<RequestNotification, 'key' | 'at'> | null
  data: { wrapper?: Record<string, string>; row?: Record<string, string> }
}

export interface RequestData {
  friendRequests: readonly FriendRequestEntry[]
  groupInvitations: readonly GroupInvitation[]
  groupJoinRequests: readonly ManagedGroupJoinRequest[]
  editionRequests: readonly EditionRequest[]
}

export interface RequestContext {
  t: TFunction<'contacts'>
  identity: (id: string) => ContactUser | undefined
  /** My own names for people; null until read, when they go by their own. */
  aliases: Readonly<Record<string, string | null>> | null
  /** My own names for groups, by chat id. */
  groupAliases: ReadonlyMap<string, string | null | undefined>
  acceptRequest: (requestId: string) => Promise<AcceptFriendRequestResult>
  rejectRequest: (requestId: string) => Promise<void>
  refreshRequests: () => Promise<void>
  refreshGroupJoinRequests: () => Promise<void>
}

const at = (createdAt: string | null | undefined) => Date.parse(createdAt ?? '') || 0

export function requestItems(data: RequestData, context: RequestContext): RequestItem[] {
  return [
    ...data.friendRequests.map((entry) => friendRequestItem(entry, context)),
    ...data.groupJoinRequests.map((row) => groupJoinItem(row, context)),
    ...data.groupInvitations.map((invitation) => groupInvitationItem(invitation, context)),
    ...data.editionRequests.map((request) => editionItem(request)),
  ]
}

/** The bell's lines for these items (lib/notification-center). */
export const requestNotifications = (items: readonly RequestItem[]): RequestNotification[] =>
  items.flatMap((item) => (item.bell ? [{ key: item.key, at: at(item.createdAt), ...item.bell }] : []))

function friendRequestItem(entry: FriendRequestEntry, context: RequestContext): RequestItem {
  const { t, aliases, identity } = context
  const { request: req, direction } = entry
  const peer = direction === 'received' ? req.sender : req.receiver
  const statusKey = friendRequestStatusKey(entry)
  // "申请添加 Agent：<name>" for agent receiver, "Agent 加入请求" for agent sender,
  // "想加你为联系人" for plain human↔human requests.
  const about = direction === 'sent'
    ? t('friendRequests.sentByMe')
    : req.receiver?.type === 'agent'
      ? t('friendRequests.addAgent', { name: shownAs(req.receiver.display_name, aliases?.[req.receiver.id]) })
      : req.sender?.type === 'agent'
        ? t('friendRequests.agentJoin')
        : t('friendRequests.wantsContact')
  // @@@1505 有附言显附言，否则默认文案。用 ?.trim()|| 与 ContactsPanel 口径一致（空白串也回落）。
  const note = req.message?.trim() || null
  // The bell is read by me alone: it names people as I call them.
  const asICallThem = (id: string) => { const row = identity(id); return row && { ...row, display_name: shownAs(row.display_name, aliases?.[id]) } }
  const line = receivedFriendRequestNotification(req, asICallThem, t)
  return {
    source: 'friend-request',
    addsFriend: req.sender?.type === 'human' && req.receiver?.type === 'human',
    key: line.key,
    createdAt: req.created_at,
    pending: direction === 'received' && req.status === 'pending',
    person: peer ? { name: shownAs(peer.display_name, aliases?.[peer.id]), avatarUrl: peer.avatar, seed: peer.id, isAgent: peer.type === 'agent' } : null,
    name: shownAs(resolveOrLoud(peer?.display_name, `friend-request ${direction} peer ${req.id}`), aliases?.[peer?.id ?? '']),
    line: note ? (direction === 'sent' ? t('friendRequests.myNote', { message: note }) : note) : about,
    status: statusKey ? t(statusKey) : null,
    detail: peer ? { peer, context: about, message: note } : null,
    accept: {
      label: t('friendRequests.accept'),
      // 同意别人加我的 Agent 会建一个「主人 + Agent + 对方」小群,页面直接带过去;真人好友那一行就地变成「已添加」。
      run: async () => {
        const result = await context.acceptRequest(req.id)
        if (result.kind !== 'group' || !result.chatId) return
        return { id: result.chatId, kind: result.kind, name: resolveOrLoud(result.name, `accepted group request ${result.chatId}`), avatar_url: null, is_muted: false }
      },
      data: {
        'data-testid': AUTOMATION_TEST_IDS.contactsPendingRequestAcceptButton,
        'data-friend-request-id': req.id,
        'data-friend-request-receiver-id': req.receiver_id,
        'data-friend-request-receiver-type': req.receiver?.type ?? 'human',
      },
    },
    reject: { label: t('friendRequests.ignore'), run: () => context.rejectRequest(req.id) },
    failure: messageForUser,
    bell: direction === 'received' ? { title: line.title, detail: line.detail, from: line.from, outcome: line.outcome } : null,
    data: { row: { 'data-request-direction': direction, 'data-request-status': req.status } },
  }
}

// @@@6418 我管理的群收到的入群申请(#858)。「谁想进哪个群」写在说明行里;有附言时附言跟在后面。
// 同意/拒绝走 decide_group_join —— 库里会按当下事实重判(人数上限、发起人是否还在群里),
// 被拒的原因已由 chatService 翻成产品文案(groupJoinError),行上原样展示,其余失败给通用文案。
function groupJoinItem(request: ManagedGroupJoinRequest, context: RequestContext): RequestItem {
  const { t, aliases, identity, groupAliases } = context
  const requester = identity(request.requester_user_id)
  const groupName = groupDisplayName({ ...request.group, alias: groupAliases.get(request.group.id) })
  const owner = request.requester_type === 'agent' ? request.requested_by_user_id : null
  const joinLine = owner
    ? t('groupJoinRequests.agentRequestedBy', { owner: shownAs(resolveOrLoud(identity(owner)?.display_name, `agent join requested by ${owner}`), aliases?.[owner]), group: groupName })
    : t('groupJoinRequests.wantsToJoin', { group: groupName })
  const note = request.message?.trim() || null
  const decide = (accept: boolean) => async () => {
    await chatService.decideGroupJoin(request.id, accept)
    await context.refreshGroupJoinRequests()
  }
  const line = managedJoinNotification(request, (id) => shownAs(identity(id)?.display_name ?? '', aliases?.[id]) || undefined, groupAliases.get(request.chat_id), t)
  return {
    source: 'group-join-request',
    key: line.key,
    createdAt: request.created_at,
    pending: request.status === 'pending',
    person: { name: shownAs(requester?.display_name ?? '', aliases?.[request.requester_user_id]), avatarUrl: requester?.avatar ?? null, seed: request.requester_user_id, isAgent: request.requester_type === 'agent' },
    name: shownAs(resolveOrLoud(requester?.display_name, `group join requester ${request.requester_user_id}`), aliases?.[request.requester_user_id]),
    line: note ? `${joinLine}: ${note}` : joinLine,
    status: request.status === 'pending' ? null : t(request.status === 'accepted' ? 'groupJoinRequests.statusAccepted' : 'groupJoinRequests.statusRejected'),
    detail: requester ? { peer: requester, context: joinLine, message: note } : null,
    accept: { label: t('friendRequests.accept'), run: decide(true), data: { 'data-testid': 'group-join-request-accept' } },
    reject: { label: t('groupJoinRequests.reject'), run: decide(false) },
    failure: messageForUser,
    bell: { title: line.title, detail: line.detail, from: line.from, outcome: line.outcome },
    data: { wrapper: { 'data-testid': 'group-join-request', 'data-join-request-id': request.id }, row: { 'data-request-status': request.status } },
  }
}

function groupInvitationItem(sent: GroupInvitation, context: RequestContext): RequestItem {
  const { t, aliases, identity, groupAliases } = context
  const invitation = invitationAsICallThem(sent, aliases, identity(sent.inviter_user_id)?.owner_user_id)
  const groupName = groupDisplayName({ name: invitation.group_name, alias: groupAliases.get(invitation.chat_id) })
  const isAgent = invitation.inviter_type === 'agent'
  const pending = invitation.status === 'pending'
  const invitedLine = t(isAgent ? 'groupInvitations.invitedBy' : 'groupInvitations.invitedByHuman', { inviter: invitation.inviter_name, owner: invitation.inviter_owner_name, group: groupName })
  const joinsLine = t(invitation.invitee_type === 'human' ? 'groupInvitations.humanJoins' : invitation.owner_will_join ? 'groupInvitations.ownerJoins' : 'groupInvitations.agentJoins')
  const note = isGroupInvitationNote(invitation.message) ? null : invitation.message?.trim() || null
  const decide = (accept: boolean) => async () => {
    await decideGroupInvitation(invitation.id, accept)
    await context.refreshRequests()
  }
  const line = groupInvitationNotification(invitation, groupAliases.get(invitation.chat_id), t)
  return {
    source: 'group-invitation',
    key: line.key,
    createdAt: invitation.created_at,
    pending,
    person: { name: invitation.inviter_name, seed: invitation.inviter_user_id, isAgent },
    name: invitation.inviter_name,
    // 同意按钮就在行上:谁会进群(你和 Agent 一同 / 只有 Agent / 你)这句同意前必须看得到,不能只放进详情。
    line: [invitedLine, invitation.invitee_type === 'agent' ? t('groupInvitations.agent', { name: invitation.invitee_name }) : null, pending ? joinsLine : null, note].filter(Boolean).join(t('common.listSeparator')),
    status: pending ? null : t(invitation.status === 'accepted' ? 'groupJoinRequests.statusAccepted' : 'groupJoinRequests.statusRejected'),
    detail: {
      peer: { id: invitation.inviter_user_id, display_name: invitation.inviter_name, avatar: null, gugu_number: null, type: isAgent ? 'agent' : 'human' },
      context: pending ? `${invitedLine}。${joinsLine}` : invitedLine,
      message: note,
    },
    accept: { label: t('friendRequests.accept'), run: decide(true), data: { 'data-testid': 'group-invitation-accept' } },
    reject: { label: t('groupJoinRequests.reject'), run: decide(false), data: { 'data-testid': 'group-invitation-reject' } },
    failure: (cause) => invitationFailure(cause, t),
    bell: { title: line.title, detail: line.detail, from: line.from, outcome: line.outcome },
    data: { wrapper: { 'data-testid': 'group-invitation', 'data-invitation-id': invitation.id }, row: { 'data-request-status': invitation.status } },
  }
}

/** A request of the edition's own: its one button opens the edition's flow, and it is listed until the edition drops it. */
function editionItem(request: EditionRequest): RequestItem {
  return {
    source: 'edition-request',
    key: `edition-request:${request.id}`,
    createdAt: request.createdAt,
    pending: true,
    person: { name: request.from.name, seed: request.from.id, isAgent: false },
    name: request.from.name,
    line: request.line,
    status: null,
    detail: { peer: { id: request.from.id, display_name: request.from.name, avatar: null, gugu_number: null, type: 'human' }, context: request.line, message: null },
    accept: { label: request.action.label, run: async () => request.action.run(), data: { 'data-testid': 'edition-request-open' } },
    failure: messageForUser,
    bell: { title: request.from.name, detail: request.line, from: { id: request.from.id, isAgent: false }, outcome: null },
    data: { wrapper: { 'data-testid': 'edition-request', 'data-request-id': request.id } },
  }
}
