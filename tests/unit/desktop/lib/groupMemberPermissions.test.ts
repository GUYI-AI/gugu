import { describe, expect, it } from 'vitest'
import { canInviteHumansToGroup, groupInviteAccess, isGroupManagerRole } from '../../../../apps/desktop/src/lib/groupMemberPermissions'

describe('shared toolbar and member-panel invitation access', () => {
  it('lets ordinary members add their own Agent even when human invitations are disabled', () => {
    expect(groupInviteAccess('group', { my_role: 'member', can_manage: false, allow_member_invite: false })).toEqual({ showInvite: true, canInviteHumans: false })
  })

  it.each(['owner', 'admin', 'member'])('a group with mounted folders applies the normal invitation rule for %s', (my_role) => {
    expect(groupInviteAccess('group', { my_role, can_manage: true, allow_member_invite: true })).toEqual({ showInvite: true, canInviteHumans: true })
  })

  it('retains authoritative manager/member human invitation rules for ordinary groups', () => {
    expect(groupInviteAccess('group', { my_role: 'admin', can_manage: true, allow_member_invite: false }).canInviteHumans).toBe(true)
    expect(groupInviteAccess('group', { my_role: 'member', can_manage: false, allow_member_invite: true }).canInviteHumans).toBe(true)
  })

  // A topic's 「+」 (title card, details, members page) names source-line members in it; the group invitation stays the group's.
  it('gives a topic seat the topic\'s 「+」 but never the group invitation, and a nonmember neither', () => {
    expect(groupInviteAccess('topic', { my_role: 'member', can_manage: false, allow_member_invite: false }).showInvite).toBe(true)
    expect(groupInviteAccess('topic', { my_role: 'admin', can_manage: true, allow_member_invite: true }).canInviteHumans).toBe(false)
    expect(groupInviteAccess('topic', null).showInvite).toBe(false)
    expect(groupInviteAccess('group', null).showInvite).toBe(false)
  })
})

// 界面判定与库里 chat.group_add_denial 同一口径:服务端判定的管理者豁免「允许成员邀请」,普通成员不豁免。
describe('canInviteHumansToGroup', () => {
  it('管理者在关了「允许成员邀请」的群里照样能拉人(以前只豁免创建者)', () => {
    expect(canInviteHumansToGroup({ my_role: 'admin', can_manage: true, allow_member_invite: false })).toBe(true)
    expect(canInviteHumansToGroup({ my_role: 'owner', can_manage: true, allow_member_invite: false })).toBe(true)
  })
  it('普通成员只在开关打开时能拉人(正对照)', () => {
    expect(canInviteHumansToGroup({ my_role: 'member', can_manage: false, allow_member_invite: false })).toBe(false)
    expect(canInviteHumansToGroup({ my_role: 'member', can_manage: false, allow_member_invite: true })).toBe(true)
  })
  it('不在群里(没有角色)的人永远不能拉人;设置没读到也不能', () => {
    expect(canInviteHumansToGroup({ my_role: null, can_manage: false, allow_member_invite: true })).toBe(false)
    expect(canInviteHumansToGroup(null)).toBe(false)
  })
  it('isGroupManagerRole 只认 owner / admin', () => {
    expect(['owner', 'admin', 'member', null, undefined, 'Owner'].map(isGroupManagerRole)).toEqual([true, true, false, false, false, false])
  })
})
