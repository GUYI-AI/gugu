// @vitest-environment jsdom
import { act } from 'react'
import '@/i18n/registerMessagingCatalog'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { annotationsFromRow } from '@gugu/core/cloud/messageItem'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { isSupportDm, pendingQuestion, readCustomerSupport, supportRows } from '@/features/support/customerSupport'
import { SupportProvider } from '@/features/support/SupportProvider'
import { SupportContext, useSupport } from '@/features/support/supportContext'
import { SupportReplies } from '@/features/support/SupportReplies'
import { chat, createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', async original => ({
  ...await original<typeof import('@/lib/supabase')>(),
  dataClient: { schema: (name: string) => ({ rpc: (method: string) => ({ abortSignal: () => rpc(name, method) }) }) },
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
  return <span>{useSupport()?.customer.serviceId ?? 'ordinary'}</span>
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

  const show = async (current: typeof state | null, activeChat = dm) => {
    const send = vi.fn(async () => 'queued')
    const reread = vi.fn(async () => current)
    await renderWithAppProviders(harness,
      <SupportContext.Provider value={{ customer: state, name: 'Smart Support', reread }}>
        <SupportReplies message={question} mobile />
      </SupportContext.Provider>,
      { chat: { activeChat, activeChatId: activeChat.id, sendMessageToChat: send } })
    return { send, reread, buttons: [...harness.container.querySelectorAll('button')] }
  }

  it.each(['解决了', '还是不行'])('rechecks and quotes the original question once for %s', async answer => {
    const { send, reread, buttons } = await show(state)
    const button = buttons.find(b => b.textContent === answer)!
    await act(async () => { button.click(); button.click() })
    expect(reread).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledExactlyOnceWith(dm.id, answer, { replyToMessageId: 'second' })
  })

  it('does not answer a different open case if the question has expired', async () => {
    const { send, buttons } = await show({ ...state, questions: ['first'] })
    await act(async () => { buttons[0]!.click() })
    expect(send).not.toHaveBeenCalled()
  })

  it('does not offer replies in an ordinary DM', async () => {
    const { buttons } = await show(state, chat({ id: 'another', peer_user_id: 'peer-1' }))
    expect(buttons).toHaveLength(0)
  })
})
