// @vitest-environment jsdom
//
// @@@6418 入群申请归通讯录「新的请求」,与好友申请同一种表达、同一张表。判据:
//   ① 申请出现在列表里,说明行写清「申请加入哪个群」,附言跟在后面;
//   ② 同意/拒绝真的调到 decide_group_join,处理完重读申请与群列表;
//   ③ 库里按当下事实拒绝(如人数已满)时,产品文案原样显示在这条申请下 —— ❌ 静默;
//   ④ 打开「新的请求」什么都不读:库里每变一次就给群主、管理员和发起人发 friend_requests_changed(gugu-backend
//     迁移 20261002091500),入群申请随那个事件读。
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NewFriendsPanel } from '../../../../apps/desktop/src/components/NewFriendsPanel'
import { chatService } from '../../../../apps/desktop/src/lib/chat'
import type { ManagedGroupJoinRequest } from '../../../../apps/desktop/src/lib/groupJoinRequests'
import type { RequestLists } from '../../../support/requestLists'
import type { ContactsContextValue } from '../../../../apps/desktop/src/store/contactsContext'
import { clickElement, createNode, createReactHarness, displayIdentity, renderWithAppProviders } from '../../../support/testHarness'

// 手机整页(传 onBack);桌面是同一张表 + 抽屉,见 NewFriendsPanelDesktop.test.tsx。
const phone = () => {}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup() })

function joinRequest(overrides: Partial<ManagedGroupJoinRequest> = {}): ManagedGroupJoinRequest {
  return {
    id: 'join-1',
    chat_id: 'group-1',
    requester_user_id: 'applicant-1',
    requester_type: 'human',
    requested_by_user_id: null,
    message: '想一起验收',
    status: 'pending',
    created_at: '2026-09-24T00:00:00.000Z',
    group: { id: 'group-1', name: '产品组', avatar_url: null },
    ...overrides,
  }
}

async function renderPanel(requests: RequestLists, contacts: Partial<ContactsContextValue> = {}) {
  await renderWithAppProviders(harness, createNode(NewFriendsPanel, { onBack: phone }), {
    chat: { identitiesById: { 'applicant-1': displayIdentity('applicant-1', { display_name: '申请人甲' }) } },
    contacts, requests,
  })
}
const joinRow = () => harness.container.querySelector('[data-testid="group-join-request"]') as HTMLElement | null

describe('#6418 通讯录「新的请求」里的入群申请', () => {
  it('出现在列表里:谁、申请加入哪个群、附言;打开面板什么都不读', async () => {
    const refreshRequests = vi.fn(async () => {})
    const refreshGroupJoinRequests = vi.fn(async () => {})
    await renderPanel({ groupJoinRequests: [joinRequest()], refreshGroupJoinRequests }, { refreshRequests })
    expect(refreshRequests).not.toHaveBeenCalled()
    expect(refreshGroupJoinRequests).not.toHaveBeenCalled()
    const row = joinRow()
    expect(row?.textContent).toContain('申请人甲')
    expect(row?.textContent).toContain('申请加入「产品组」')
    expect(row?.textContent).toContain('想一起验收')
  })

  it('反例:什么请求都没有时只有一句空态,没有入群申请那一行', async () => {
    await renderPanel({ groupJoinRequests: [] })
    expect(joinRow()).toBeNull()
    expect(harness.container.textContent).toContain('没有新的请求')
  })

  it('同意:调 decide_group_join,然后重读申请;群列表不读,新成员由那个群的事件带来', async () => {
    const decide = vi.spyOn(chatService, 'decideGroupJoin').mockResolvedValue('accepted')
    const refreshGroupJoinRequests = vi.fn(async () => {})
    await renderPanel({ groupJoinRequests: [joinRequest()], refreshGroupJoinRequests })
    refreshGroupJoinRequests.mockClear()
    await clickElement(harness.container.querySelector('[data-testid="group-join-request-accept"]') as HTMLElement)
    await act(async () => { await Promise.resolve() })
    expect(decide).toHaveBeenCalledWith('join-1', true)
    expect(refreshGroupJoinRequests).toHaveBeenCalledTimes(1)
  })

  it('库里拒绝(人数已满):把产品文案显示在这条申请下,不重读', async () => {
    vi.spyOn(chatService, 'decideGroupJoin').mockRejectedValue(new Error('群成员已满，先调高人数上限再处理'))
    const refreshGroupJoinRequests = vi.fn(async () => {})
    await renderPanel({ groupJoinRequests: [joinRequest()], refreshGroupJoinRequests })
    refreshGroupJoinRequests.mockClear()
    await clickElement(harness.container.querySelector('[data-testid="group-join-request-accept"]') as HTMLElement)
    await act(async () => { await Promise.resolve() })
    expect(joinRow()?.querySelector('[role="alert"]')?.textContent).toContain('群成员已满')
    expect(refreshGroupJoinRequests).not.toHaveBeenCalled()
  })

  it('#6704 已处理的申请留在列表里:行尾是灰字状态、没有按钮', async () => {
    await renderPanel({ groupJoinRequests: [
      joinRequest(),
      joinRequest({ id: 'join-2', status: 'accepted' }),
      joinRequest({ id: 'join-3', status: 'rejected' }),
    ] })
    const rows = [...harness.container.querySelectorAll('[data-testid="group-join-request"]')] as HTMLElement[]
    const byId = (id: string) => rows.find((row) => row.dataset.joinRequestId === id)!
    expect(byId('join-1').querySelector('[data-testid="group-join-request-accept"]')).not.toBeNull()
    expect(byId('join-2').textContent).toContain('已同意')
    expect(byId('join-3').textContent).toContain('已拒绝')
    for (const id of ['join-2', 'join-3']) expect(byId(id).querySelector('button')).toBeNull()
  })

  it('我给申请人设过备注:这一行和点开的详情都用备注名', async () => {
    await renderPanel({ groupJoinRequests: [joinRequest()] }, { contacts: [{ id: 'applicant-1', display_name: '申请人甲', avatar: null, alias: '老同事' }] })
    expect(joinRow()?.textContent).toContain('老同事')
    expect(joinRow()?.textContent).not.toContain('申请人甲')
    await clickElement(joinRow()!.querySelector('[role="button"]') as HTMLElement)
    const detail = document.querySelector('[data-testid="request-detail"]')
    expect(detail?.textContent).toContain('老同事')
    expect(detail?.textContent).not.toContain('申请人甲')
  })

  it('替别人拉 Agent 的申请:说明行写的是谁要把 Agent 拉进哪个群', async () => {
    await renderWithAppProviders(harness, createNode(NewFriendsPanel, { onBack: phone }), {
      chat: { identitiesById: {
        'agent-1': displayIdentity('agent-1', { type: 'agent', display_name: '写代码的' }),
        'member-1': displayIdentity('member-1', { display_name: '成员乙' }),
      } },
      requests: { groupJoinRequests: [joinRequest({ requester_user_id: 'agent-1', requester_type: 'agent', requested_by_user_id: 'member-1', message: null })] },
    })
    expect(joinRow()?.textContent).toContain('写代码的')
    expect(joinRow()?.textContent).toContain('成员乙 申请将该智能体加入「产品组」')
  })
})
