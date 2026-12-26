// @vitest-environment jsdom
import { act } from 'react'
import '@/i18n/registerMessagingCatalog'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { isSupportDm, pendingQuestion, readCustomerSupport, supportNotice, supportRows } from '@/features/support/customerSupport'
import { chatPreviewText } from '@/lib/systemNoticeText'
import { parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import { i18n } from '@/i18n/runtime'
import { support } from '@/features/support/supportApi'
import { useContactVisibility, useConversationPeer } from '@/lib/messages/conversationPeer'
import { SupportProvider } from '@/features/support/SupportProvider'
import { SupportContext, supportNoticeTitle, useSupport } from '@/features/support/supportContext'
import { SupportReplies } from '@/features/support/SupportReplies'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../support/testHarness'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', async original => ({
  ...await original<typeof import('@/lib/supabase')>(),
  dataClient: { schema: (name: string) => ({
    rpc: (method: string, params?: unknown) => method === 'support_whoami'
      ? { abortSignal: () => rpc(name, method) }
      : rpc(name, method, params),
  }) },
}))

const dm = chat({ peer_user_id: 'peer-1' })
const who = { enabled: true, service_user_id: 'peer-1', dm_chat_id: dm.id, feedback_message_ids: [] as string[] }
const state = readCustomerSupport({ ...who, pending_confirmation_message_ids: ['first', 'second'] })!
const question = message({ id: 'second', content: 'Any better?' })

describe('customer support identity and intake', () => {
  it('requires the admitted service and the exact private conversation even for namesakes', () => {
    expect(isSupportDm(dm, state)).toBe(true)
    expect(isSupportDm(dm, readCustomerSupport({ enabled: false }))).toBe(false)
    expect(isSupportDm(dm, readCustomerSupport({ ...who, dm_chat_id: null }))).toBe(false)
    expect(isSupportDm({ ...dm, kind: 'group' }, state)).toBe(false)
    expect(isSupportDm({ ...dm, id: 'another' }, state)).toBe(false)
    expect(isSupportDm(chat({ name: '智能客服', peer_user_id: 'other' }), state)).toBe(false)
    expect(readCustomerSupport({ ...who, staff: { can_handle: true } })).toEqual({ ...state, questions: [] })
  })

  it('opens a section at each message the server names as a feedback start, after the first', () => {
    const item = (seq: number) => message({ id: String(seq), seq, is_mine: true, sender_user_id: 'user-1' })
    const messages = [item(1), item(2), question, item(5), item(6)]
    const named = readCustomerSupport({ ...who, feedback_message_ids: ['1', '5'] })!
    const rows = supportRows(messages, named)
    expect(rows.map(row => row.message)).toEqual(messages)
    expect(rows.filter(row => row.newFeedback).map(row => row.message.seq)).toEqual([5])
    expect(supportRows([{ ...item(5), chat_id: 'ordinary' }], named)[0]?.newFeedback).toBe(false)
  })

  it('does not infer a pending question from the text, missing fields, other senders or retractions', () => {
    expect(pendingQuestion(state, question)).toBe(true)
    expect(pendingQuestion(readCustomerSupport(who), question)).toBe(false)
    for (const change of [{ id: 'unrelated' }, { sender_user_id: 'other' }, { chat_id: 'other' }, { is_mine: true }, { retracted_at: 'now' }]) {
      expect(pendingQuestion(state, { ...question, content: '这次的问题解决了吗？', ...change })).toBe(false)
    }
  })
})

const FIXED = '反馈修好了 / Issue fixed\n你 2026-12-20 反馈的问题已经修好，更新到最新版就能用上。\nThe problem you reported on 2026-12-20 is fixed in the latest version.\n> 导出时一直转圈'
const noticeOf = (payload: string, content = '积分到账 +5 / 5 credits added') => message({ id: 'n1', content, client_message_id: `support-notice:n1:${payload}` })

describe('a notice from the support identity', () => {
  it('is read from the marker the server writes, and only in the account\'s own support conversation', () => {
    expect(supportNotice(state, noticeOf('credits:12.5:invite'))).toEqual({ kind: 'credits', amount: 12.5, invite: true })
    expect(supportNotice(state, noticeOf('expired:1798000000'))).toEqual({ kind: 'expired', at: 1798000000000 })
    expect(supportNotice(state, noticeOf('fixed:1798000000', FIXED))).toEqual({ kind: 'fixed', at: 1798000000000, words: '导出时一直转圈' })
    for (const change of [{ sender_user_id: 'friend' }, { chat_id: 'ordinary' }, { is_mine: true }, { retracted_at: 'now' }, { id: 'other' }]) {
      expect(supportNotice(state, { ...noticeOf('credits:5:grant'), ...change })).toBeNull()
    }
    for (const payload of ['credits:-5:grant', 'credits:5', 'credits:5:gift', 'expired:soon', 'fixed:', 'later:1']) expect(supportNotice(state, noticeOf(payload))).toBeNull()
    expect(supportNotice(null, noticeOf('credits:5:grant'))).toBeNull()
  })

  it('is a notice only in that conversation: any other message is its words, there, in the list and in a notification', () => {
    const ordinary = { ...noticeOf('credits:5:grant', 'hello'), chat_id: 'ordinary', sender_user_id: 'friend' }
    expect(supportNotice(state, ordinary)).toBeNull()
    expect(parseSystemNotice(ordinary)).toBeNull()
    expect(chatPreviewText({ last_message_preview: ordinary.content, last_message_notice: parseSystemNotice(ordinary), last_message_send_group_size: null })).toBe('hello')
  })
})

it('the list says a notice by its title in the reader\'s language, only in the support conversation', async () => {
  const row = { ...dm, last_message_support_notice: 'fixed' as const }
  await i18n.changeLanguage('zh-CN')
  expect(supportNoticeTitle(row, state)).toBe('反馈修好了')
  await i18n.changeLanguage('en-US')
  expect(supportNoticeTitle(row, state)).not.toMatch(/[\u4e00-\u9fff]/)
  await i18n.changeLanguage('zh-CN')
  for (const [other, known] of [[{ ...row, id: 'ordinary' }, state], [row, null], [dm, state]] as const) expect(supportNoticeTitle(other, known)).toBeNull()
})

function Identity() {
  return <span>{useSupport()?.serviceId ?? 'ordinary'}</span>
}

describe('customer conversation', () => {
  let harness: ReturnType<typeof createReactHarness>
  beforeEach(() => { harness = createReactHarness(); rpc.mockReset() })
  afterEach(() => { harness.cleanup(); resetInstallationCapabilitiesForTest(null) })

  it('does not probe support on a feedback-only installation', async () => {
    resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['feedback']) })
    await renderWithAppProviders(harness, <SupportProvider active><Identity /></SupportProvider>)
    expect(rpc).not.toHaveBeenCalled()
    expect(harness.container.textContent).toBe('ordinary')
  })

  it('keeps unadmitted customers on ordinary chat', async () => {
    resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['support']) })
    rpc.mockResolvedValue({ data: { enabled: false }, error: null })
    await renderWithAppProviders(harness, <SupportProvider active><Identity /></SupportProvider>)
    expect(rpc).toHaveBeenCalledWith('support_dm', 'support_whoami')
    expect(harness.container.textContent).toBe('ordinary')
  })

  it('uses the directory name and picture while keeping the agent record intact', async () => {
    const original = displayIdentity('peer-1', { type: 'agent', display_name: 'Desk', avatar: '/service.png', owner_user_id: 'owner' })
    function Peer({ current = dm, avatar = original.avatar }: { current?: typeof dm; avatar?: string | null }) {
      const peer = useConversationPeer(current, { [original.id]: { ...original, avatar } })
      const visible = useContactVisibility()
      return <output>{JSON.stringify([peer.identity?.display_name, peer.identity?.avatar, peer.isAgent,
        peer.controls?.openProfile, peer.controls?.apps, visible(original.id), visible('someone')])}</output>
    }
    const read = () => JSON.parse(harness.container.textContent!)
    await harness.render(<SupportContext.Provider value={state}><Peer /></SupportContext.Provider>)
    expect(read()).toEqual(['Desk', '/service.png', false, false, false, false, true])
    await harness.render(<SupportContext.Provider value={state}><Peer avatar={null} /></SupportContext.Provider>)
    expect(read()[1]).toBeNull()
    await harness.render(<SupportContext.Provider value={state}><Peer avatar="./assets/app/gugu-icon-512.png" /></SupportContext.Provider>)
    expect(read()[1]).toBe('/assets/app/gugu-icon-512.png')
    await harness.render(<SupportContext.Provider value={state}><Peer current={{ ...dm, id: 'another' }} /></SupportContext.Provider>)
    expect(read()[2]).toBe(true)
    await harness.render(<Peer />)
    expect(read()).toEqual(['Desk', '/service.png', true, null, null, true, true])
    expect(original.owner_user_id).toBe('owner')
  })

  const show = async (activeChat = dm) => {
    const send = vi.fn(async () => 'queued')
    const toast = vi.fn()
    resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['support']) })
    rpc.mockResolvedValueOnce({ data: { ...who, pending_confirmation_message_ids: state.questions }, error: null })
    await renderWithAppProviders(harness,
      <SupportProvider active>
        <SupportReplies message={question} mobile />
      </SupportProvider>,
      { chat: { activeChat, activeChatId: activeChat.id, sendMessageToChat: send }, toast })
    return { send, toast, buttons: [...harness.container.querySelectorAll('button')] }
  }

  it.each([
    ['zh-CN', '解决了', true], ['zh-CN', '还是不行', false],
    ['en-US', 'Solved', true], ['en-US', 'Still not working', false],
  ] as const)('shows %s %s and sends only the original question ID and decision', async (language, label, solved) => {
    await i18n.changeLanguage(language)
    const { send, buttons } = await show()
    rpc.mockResolvedValueOnce({ data: { message_id: 'delivered' }, error: null, status: 200 })
    const button = buttons.find(b => b.textContent === label)!
    await act(async () => { button.click(); button.click() })
    expect(rpc.mock.calls).toEqual([['support_dm', 'support_whoami'],
      ['support_dm', 'support_confirm', { p_question_id: 'second', p_solved: solved }]])
    expect(send).not.toHaveBeenCalled()
    expect(support.peekValue()?.questions).toEqual(['first'])
    expect(harness.container.querySelector('button')).toBeNull()
  })

  it('retires only the expired question on a conflict and never posts a second reply', async () => {
    const { send, buttons, toast } = await show()
    rpc.mockResolvedValueOnce({ status: 409, error: { message: 'support_confirmation_expired' } })
    await act(async () => { buttons[0]!.click() })
    expect(send).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(expect.any(String), 'info')
    expect(support.peekValue()?.questions).toEqual(['first'])
    expect(harness.container.querySelector('button')).toBeNull()
  })

  it('allows a retry for an unknown conflict or malformed receipt', async () => {
    const { buttons, toast } = await show()
    for (const reply of [{ status: 409, error: { message: 'other' } }, { status: 200, data: {} }]) {
      rpc.mockResolvedValueOnce(reply)
      await act(async () => { buttons[0]!.click() })
      expect(buttons[0]!.disabled).toBe(false)
      expect(toast).toHaveBeenCalledWith(expect.any(String), 'error')
      expect(support.peekValue()?.questions).toEqual(state.questions)
    }
  })

  it('does not offer replies in an ordinary DM', async () => {
    const { buttons } = await show(chat({ id: 'another', peer_user_id: 'peer-1' }))
    expect(buttons).toHaveLength(0)
  })
})
