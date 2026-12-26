// @vitest-environment jsdom
// 桌面「新的请求」:与分组页同一副版式(页头 + 计数、右边抽屉)。各类请求(好友 / Agent 申请、入群申请、群邀请)是一张表,
// 按申请时间新的在前(owner msg:c0fe0890),❌ 页签、❌ 分节、❌ 等我处理的提前;名字那行末尾是申请时间。
// 单列,行尾只放一样东西:等我处理的是「忽略 · 同意」(次要在左、主要在右,同全产品的确认框),其余是灰字状态。
// 点一行在右边抽屉里看详情,抽屉底部是同样次序的同一对操作;那一行同时高亮。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NewFriendsPanel } from '../../../../apps/desktop/src/components/NewFriendsPanel'
import { friendRequestEntries } from '../../../../apps/desktop/src/lib/requestHistory'
import type { FriendRequest } from '../../../../packages/core/src/shared/types/contacts'
import { clickElement, contact, createNode, createReactHarness, displayIdentity, renderWithAppProviders } from '../../../support/testHarness'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup() })

const me = contact({ id: 'me', display_name: '我' })
const myAgent = contact({ id: 'my-agent', type: 'agent', display_name: '前端设计', owner_user_id: 'me' })
const peer = (id: string, name: string) => contact({ id, display_name: name, gugu_number: 200123 })
const req = (id: string, from: ReturnType<typeof contact>, to: ReturnType<typeof contact>, status: FriendRequest['status'], message: string | null = null, created_at = '2026-11-20T04:00:00Z'): FriendRequest =>
  ({ id, sender_id: from.id, receiver_id: to.id, sender: from, receiver: to, message, status, created_at })
// Asked in this order, oldest first: Bob (answered), Zoe, the invitation, Ann (mine), Tom (to my Agent).
const received = [
  req('zoe', peer('p-zoe', 'Zoe 周'), me, 'pending', '想拉你进评审群', '2026-11-20T02:00:00Z'),
  req('tom', peer('p-tom', '汤姆'), myAgent, 'pending', null, '2026-11-20T05:00:00Z'),
  req('bob', peer('p-bob', '鲍勃'), me, 'accepted', null, '2026-11-20T01:00:00Z'),
]
const sent = [req('ann', me, peer('p-ann', 'Ann'), 'pending', '上次会上聊过', '2026-11-20T04:00:00Z')]
const invitation = {
  id: 'inv-1', chat_id: 'group-1', group_name: '论文评审', inviter_user_id: 'p-eve', inviter_type: 'human' as const, inviter_name: 'Eve', inviter_owner_name: '',
  invitee_user_id: 'me', invitee_name: '我', invitee_type: 'human' as const, decision_user_id: 'me',
  owner_will_join: false, message: '', status: 'pending' as const, created_at: '2026-11-20T03:00:00Z',
}
const $ = (selector: string) => harness.container.querySelector(selector) as HTMLElement | null
const names = () => [...harness.container.querySelectorAll<HTMLElement>('.nfp-reqrow .nfp-name')].map((name) => name.textContent)
const row = (name: string) => [...harness.container.querySelectorAll<HTMLElement>('.nfp-reqrow')].find((element) => element.textContent?.includes(name))!
const buttons = (element: HTMLElement) => [...element.querySelectorAll('button')].map((button) => button.textContent)

describe('new requests: one list by time, single column, drawer', () => {
  it('mixes every kind into one list, newest first, pending not lifted, each with its time; no tabs, no sections', async () => {
    await renderWithAppProviders(harness, createNode(NewFriendsPanel, {}), { requests: { friendRequests: friendRequestEntries(received, sent), groupInvitations: [invitation] } })
    expect(harness.container.querySelector('[role="tab"]')).toBeNull()
    expect(harness.container.querySelector('section')).toBeNull()
    expect(names()).toEqual(['汤姆', 'Ann', 'Eve', 'Zoe 周', '鲍勃'])
    expect($('[data-testid="new-requests"] [data-slot="pane-header"]')?.textContent).toContain('3 个待处理')
    expect(buttons(row('Zoe 周'))).toEqual(['忽略', '同意'])
    expect(row('Ann').textContent).toContain('等待验证')
    expect(buttons(row('Ann'))).toEqual([])
    for (const name of names()) expect(row(name!).querySelector('.gg-list-row-meta')?.textContent).toMatch(/\S/)
  })

  it('is the same one list on the phone', async () => {
    await renderWithAppProviders(harness, createNode(NewFriendsPanel, { onBack: () => {} }), { requests: { friendRequests: friendRequestEntries(received, sent), groupInvitations: [invitation] } })
    expect(harness.container.querySelector('[role="tab"]')).toBeNull()
    expect(names()).toEqual(['汤姆', 'Ann', 'Eve', 'Zoe 周', '鲍勃'])
  })

  // Design 12-17: friend requests, join requests and invitations are one row shape. The time sits on the name's line, the
  // actions on the second line; the right action is 同意 for all three, the left one 忽略 (friend) or 拒绝 (group);
  // the avatar is 36 on the phone and 32 on desktop for every kind.
  for (const [where, props, avatar] of [['desktop', {}, '32px'], ['phone', { onBack: () => {} }, '36px']] as const) {
    it(`gives the three kinds one row shape on ${where}`, async () => {
      const join = { id: 'join-1', chat_id: 'group-2', requester_user_id: 'p-joe', requester_type: 'human' as const, requested_by_user_id: null,
        message: null, status: 'pending' as const, created_at: '2026-11-20T03:30:00Z', group: { id: 'group-2', name: '产品组', avatar_url: null } }
      await renderWithAppProviders(harness, createNode(NewFriendsPanel, props), {
        chat: { identitiesById: { 'p-joe': displayIdentity('p-joe', { display_name: 'Joe' }) } },
        requests: { friendRequests: friendRequestEntries(received, sent), groupInvitations: [invitation], groupJoinRequests: [join] },
      })
      expect(buttons(row('Zoe 周'))).toEqual(['忽略', '同意'])
      expect(buttons(row('Eve'))).toEqual(['拒绝', '同意'])
      expect(buttons(row('Joe'))).toEqual(['拒绝', '同意'])
      for (const name of ['Zoe 周', 'Eve', 'Joe', '鲍勃']) {
        const [first, second] = row(name).querySelectorAll<HTMLElement>('.gg-list-row-line')
        expect(first.querySelector('.nfp-name')?.textContent).toBe(name)
        expect(first.querySelector('.gg-list-row-meta')?.textContent).toMatch(/\S/)
        expect(second.querySelector('.gg-list-row-trailing')?.textContent).toMatch(/\S/)
        expect((row(name).querySelector('.gg-list-row-leading')?.firstElementChild as HTMLElement | null)?.style.width).toBe(avatar)
      }
    })
  }

  it('opens the detail in the drawer with the same actions in the same order, highlights the row, and closes after deciding', async () => {
    const acceptRequest = vi.fn(async () => ({ chatId: null, name: null, kind: null, created: false }))
    await renderWithAppProviders(harness, createNode(NewFriendsPanel, {}), { requests: { friendRequests: friendRequestEntries(received, sent), acceptRequest } })
    await clickElement(row('Zoe 周'))
    const detail = $('[data-testid="contacts-detail-drawer"] [data-testid="request-detail"]')!
    expect(detail.textContent).toContain('想拉你进评审群')
    expect(detail.textContent).toContain('200123')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(row('Zoe 周').hasAttribute('data-selected')).toBe(true)
    expect(buttons(detail).filter((label) => label === '忽略' || label === '同意')).toEqual(['忽略', '同意'])
    await clickElement([...detail.querySelectorAll('button')].find((button) => button.textContent === '同意')!)
    expect(acceptRequest).toHaveBeenCalledWith('zoe')
    expect($('[data-testid="request-detail"]')).toBeNull()
  })

  it('accepting an agent\'s request opens its group with the count of the group\'s roster cell, read by no one here', async () => {
    const acceptRequest = vi.fn(async () => ({ chatId: 'g-new', name: '三人群', kind: 'group' as const, created: true }))
    const onOpenGroupChat = vi.fn()
    await renderWithAppProviders(harness, createNode(NewFriendsPanel, { onOpenGroupChat }), {
      requests: { friendRequests: friendRequestEntries(received, sent), acceptRequest },
    })
    await clickElement([...row('汤姆').querySelectorAll('button')].find((button) => button.textContent === '同意')!)
    expect(onOpenGroupChat).toHaveBeenCalledWith(expect.objectContaining({ id: 'g-new', name: '三人群' }))
  })

  it('keeps one row highlighted: opening another request hands the drawer over and un-highlights the previous row', async () => {
    await renderWithAppProviders(harness, createNode(NewFriendsPanel, {}), { requests: { friendRequests: friendRequestEntries(received, sent) } })
    const selected = () => harness.container.querySelectorAll('.nfp-reqrow[data-selected]')
    for (const name of ['Zoe 周', '鲍勃', 'Ann']) await clickElement(row(name))
    expect(selected()).toHaveLength(1)
    expect(row('Ann').hasAttribute('data-selected')).toBe(true)
    expect(document.querySelectorAll('[data-testid="request-detail"]')).toHaveLength(1)
    expect($('[data-testid="contacts-detail-drawer"] [data-testid="request-detail"]')?.textContent).toContain('上次会上聊过')
    await clickElement($('[data-testid="contacts-detail-drawer"] [data-drawer-back] button')!)
    expect(selected()).toHaveLength(0)
  })

  it('says so when there is nothing at all', async () => {
    await renderWithAppProviders(harness, createNode(NewFriendsPanel, {}), { requests: { friendRequests: [] } })
    expect($('[data-testid="new-requests"]')?.textContent).toContain('没有新的请求')
  })
})
