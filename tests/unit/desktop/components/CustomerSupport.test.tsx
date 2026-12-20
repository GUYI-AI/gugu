// @vitest-environment jsdom
import { act } from 'react'
import '@/i18n/registerMessagingCatalog'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { annotationsFromRow } from '@gugu/core/cloud/messageItem'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { isSupportDm, pendingQuestion, readCustomerSupport, supportRows } from '@/features/support/customerSupport'
import { i18n } from '@/i18n/runtime'
import { support } from '@/features/support/supportApi'
import { useContactVisibility, useConversationPeer } from '@/lib/messages/conversationPeer'
import { SupportProvider } from '@/features/support/SupportProvider'
import { SupportContext, useSupport } from '@/features/support/supportContext'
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
const who = { enabled: true, service_user_id: 'peer-1', dm_chat_id: dm.id }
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

  it('keeps the case number through the message parser and separates only the next feedback text', () => {
    const item = (seq: number, number: number, image = false) => message({
      id: String(seq), seq, is_mine: true, sender_user_id: 'user-1', content_type: image ? 'attachment' : 'text',
      annotations: annotationsFromRow([{ number: 1, target: 'Feedback', promptText: 'Feedback', comment: '', support_feedback: number }]),
    })
    const messages = [item(1, 12), item(2, 12, true), item(3, 12, true), question, item(5, 13), item(6, 13, true)]
    const rows = supportRows(messages, state)
    expect(rows.map(row => row.message.id)).toEqual(messages.map(m => m.id))
    expect(rows.filter(row => 'newFeedback' in row && row.newFeedback).map(row => row.message.seq)).toEqual([5])
    expect(rows.flatMap(row => row.message.annotations ?? [])).toEqual([])
    expect(messages[0]?.annotations?.[0]?.support_feedback).toBe(12)
    expect(supportRows(messages.slice(1, 3), state).some(row => 'newFeedback' in row && row.newFeedback)).toBe(false)
    const other = { ...item(3, 12), chat_id: 'ordinary' }
    expect(supportRows([other], state)[0]?.message).toBe(other)
  })

  it('does not infer a pending question from the text, missing fields, other senders or retractions', () => {
    expect(pendingQuestion(state, question)).toBe(true)
    expect(pendingQuestion(readCustomerSupport(who), question)).toBe(false)
    for (const change of [{ id: 'unrelated' }, { sender_user_id: 'other' }, { chat_id: 'other' }, { is_mine: true }, { retracted_at: 'now' }]) {
      expect(pendingQuestion(state, { ...question, content: '这次的问题解决了吗？', ...change })).toBe(false)
    }
  })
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
