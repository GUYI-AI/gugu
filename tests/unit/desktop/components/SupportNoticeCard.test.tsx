// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MessageBubble } from '@/components/chat/MessageBubble'
import { SupportContext } from '@/features/support/supportContext'
import { setLocalePreference } from '@/i18n'
import { UI_EVENTS } from '@/lib/uiEvents'
import { createNode, createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'
import { freshReplicaAccount } from '../../../support/replicaAccount'

const support = { serviceId: 'peer-1', chatId: 'chat-1', questions: [], feedback: [] }
const FIXED = '反馈修好了 / Issue fixed\n你 2026-12-20 反馈的问题已经修好，更新到最新版就能用上。\nThe problem you reported on 2026-12-20 is fixed in the latest version.\n> 导出时一直转圈'
const noticeOf = (payload: string, content = '积分到账 +5 / 5 credits added') =>
  message({ id: 'n1', chat_id: 'chat-1', sender_user_id: 'peer-1', is_mine: false, content, client_message_id: `support-notice:n1:${payload}` })

let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => { await freshReplicaAccount('user-1'); harness = createReactHarness(); setLocalePreference('zh-CN') })
afterEach(() => { harness.cleanup() })

const show = (row: ReturnType<typeof message>, known: typeof support | null = support) => renderWithAppProviders(harness,
  <SupportContext.Provider value={known}>{createNode(MessageBubble, {
    msg: row, onReaction: vi.fn(), memberReadSeqs: {}, onQuote: vi.fn(), onForward: vi.fn(), onDelete: vi.fn(),
  })}</SupportContext.Provider>)
const card = (kind: string) => harness.container.querySelector<HTMLElement>(`[data-card-type="${kind}"]`)

it('draws credits as a card, without a bubble around it, that opens the account\'s credits', async () => {
  const opened = vi.fn()
  window.addEventListener(UI_EVENTS.openSettings, opened)
  await show(noticeOf('credits:5:invite'))
  for (const words of ['积分到账', '+5 积分', '邀请好友奖励']) expect(card('credits')!.textContent).toContain(words)
  expect(harness.container.textContent).not.toContain('credits added')
  expect(harness.container.querySelector('[data-bubble-tail]')).toBeNull()
  const see = [...card('credits')!.querySelectorAll('button')].find(button => button.textContent === '查看积分')!
  act(() => see.click())
  expect(opened).toHaveBeenCalledOnce()
  window.removeEventListener(UI_EVENTS.openSettings, opened)
})

it('writes an amount as the account page does: at most two decimals', async () => {
  await show(noticeOf('credits:9.16666667:invite'))
  expect(card('credits')!.textContent).toContain('+9.17 积分')
  await show(noticeOf('credits:1200:grant'))
  expect(card('credits')!.textContent).toMatch(/\+1,200 积分查看积分$/)
})

it('draws an ended membership and a fixed problem, in the reader\'s language', async () => {
  await show(noticeOf('expired:1798000000', '会员'))
  expect(card('expired')!.textContent).toMatch(/你的会员已在.*查看会员$/)
  expect(card('expired')!.textContent).not.toContain('开通')
  await show(noticeOf('fixed:1798000000', FIXED))
  expect(card('fixed')!.textContent).toContain('「导出时一直转圈」已经修好')
  act(() => setLocalePreference('en-US'))
  await show(noticeOf('fixed:1798000000', FIXED))
  expect(card('fixed')!.textContent).toContain('is fixed: “导出时一直转圈”')
})

it('shows the words for an unknown kind and outside the support conversation', async () => {
  await show(noticeOf('later:1', '新的一种 / something new'))
  expect(harness.container.querySelector('[data-card-type]')).toBeNull()
  expect(harness.container.textContent).toContain('something new')
  await show(noticeOf('credits:5:grant'), null)
  expect(harness.container.querySelector('[data-card-type]')).toBeNull()
  expect(harness.container.textContent).toContain('credits added')
})
