import type { AgentDisplayStatus, GroupAgentItem, GroupCollabSnapshot, GroupMemberItem, GroupMemberRole } from '@gugu/core/shared/types/chat'
import type { Identity } from '../lib/displayIdentity'
import type { MemberProfileCardModel } from './MemberProfileCard'
import type { Popover } from './ui/Popover'
import { messageReferencedUserIds } from '../lib/messages/messageReferencedUserIds'
import { isDom } from '@shared/dom-realm'
import { shownAs } from '../lib/contactDisplayName'

export type MemberProfileSide = 'left' | 'right'

// 打开它的那个元素(头像/成员行)是这张卡的 Popover.Trigger,payload 就是这一份:卡贴着它、随列表滚动跟着它,
// 再点它就关(owner 11-09)。❌ 拍下 getBoundingClientRect 当锚点:列表一滚卡片就留在原地(owner 2a)。
export type ActiveMemberProfile = { member: MemberProfileCardModel; preferredSide?: MemberProfileSide; closeForMention?: () => void }
/** One profile card per host; every avatar / member row that opens it is a `Popover.Trigger handle={…} payload={…}`. */
export type MemberProfileHandle = ReturnType<typeof Popover.createHandle<ActiveMemberProfile>>
/**
 * In a profile card (`data-profile-card`) or a sheet (the phone's card, a share sheet the card opened). A layer a card was
 * opened from (a receipt list) keeps itself on such a press: closing it would unmount the row the card hangs from.
 */
export function isInProfileCard(target: EventTarget | null): boolean {
  return isDom(target, 'Element') && target.closest('[data-profile-card], .gg-sheet-content') !== null
}
/** What a message list needs to make its avatars open the host's card. */
export type MemberProfileOpener = { handle: MemberProfileHandle }

export function agentOwnerDisplayName(
  identity: Identity,
  identities: Readonly<Record<string, Identity>>,
): string | null {
  if (identity.type !== 'agent' || !identity.owner_user_id) return null
  return identities[identity.owner_user_id]?.display_name ?? null
}

// The bio is a profile-cell field: the card that shows it reads it there (MemberProfilePopover, @@@profile-cell).
export function toIdentityProfile(identity: Identity, role: GroupMemberRole = 'member', scope: 'direct' | 'group' = 'direct', agent?: GroupAgentItem, status?: AgentDisplayStatus, ownerDisplayName?: string | null): MemberProfileCardModel {
  return {
    id: identity.id,
    guguNumber: identity.gugu_number,
    displayName: identity.display_name,
    removedAt: identity.removed_at,
    avatar: identity.avatar,
    email: null,
    type: identity.type,
    ownerUserId: identity.type === 'agent' ? identity.owner_user_id : undefined,
    ownerDisplayName: identity.type === 'agent' ? ownerDisplayName ?? null : undefined,
    role,
    profileScope: scope,
    agentStatus: identity.type === 'agent' ? identity.removed_at ? 'removed' : status : undefined,
    listenMode: agent?.listen_mode,
  }
}

/** A profile with my aliases: the person's, and in an agent's `ownerDisplayName` (only ever drawn) its owner's. */
export function withMyAliases(profile: MemberProfileCardModel, aliases: Readonly<Record<string, string | null>>): MemberProfileCardModel {
  const alias = aliases[profile.id]
  const ownerAlias = profile.ownerUserId ? aliases[profile.ownerUserId] : null
  if (!alias && !ownerAlias) return profile
  return { ...profile, alias, ownerDisplayName: ownerAlias || profile.ownerDisplayName }
}

export function memberShownName(profile: Pick<MemberProfileCardModel, 'displayName' | 'alias'>): string {
  return shownAs(profile.displayName, profile.alias)
}

export function toHumanProfile(member: GroupMemberItem, identity: Identity): MemberProfileCardModel { return toIdentityProfile(identity, member.role, 'group') }

export function toAgentProfile(agent: GroupAgentItem, identity: Identity, status?: AgentDisplayStatus, ownerDisplayName?: string | null): MemberProfileCardModel { return toIdentityProfile(identity, agent.role, 'group', agent, status, ownerDisplayName) }

/**
 * 名册成员的资料 + 消息引用到(发过言、被回复、被 @)但已不在名册的人(退群 / 被移出)的资料(#2383)。后者的身份由消息窗口写入时提交
 * (chatMessageWindowPublication),这里只要 identitiesById 里有就出资料,标 membership: 'former' —— 成员列表
 * 靠这个标记不列他,消息气泡和资料卡照常(#5610 §2.3)。名册还没读到(null)时,谁在册未知:标 membership: 'unknown'。
 */
export function buildMemberProfileMap(
  snapshot: GroupCollabSnapshot | null,
  identities: Readonly<Record<string, Identity>>,
  agentStatuses: Record<string, AgentDisplayStatus> = {},
  messages: Parameters<typeof messageReferencedUserIds>[0] = [],
): Record<string, MemberProfileCardModel> {
  const profiles: Record<string, MemberProfileCardModel> = {}
  for (const member of snapshot?.humans ?? []) if (identities[member.id]) profiles[member.id] = toHumanProfile(member, identities[member.id])
  for (const agent of snapshot?.agents ?? []) if (identities[agent.id]) profiles[agent.id] = toAgentProfile(agent, identities[agent.id], agentStatuses[agent.id], agentOwnerDisplayName(identities[agent.id], identities))
  for (const id of messageReferencedUserIds(messages)) if (!profiles[id] && identities[id]) profiles[id] = { ...toIdentityProfile(identities[id], 'member', 'group', undefined, undefined, agentOwnerDisplayName(identities[id], identities)), membership: snapshot ? 'former' : 'unknown' }
  return profiles
}
