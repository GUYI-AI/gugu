// @vitest-environment jsdom
import type { ChatCommands } from '@gugu/session-chat-ui'
import { openMessageSender } from '../../../../apps/desktop/src/lib/openMessageSender'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clickElement, createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'
import { readComposer, writeComposer } from '../../../support/composerEditor'
import { stubVisibleIntersection } from '../../../support/visibleIntersection'
import { EMPTY, state as outboxState } from '../../../../apps/desktop/src/lib/outbox/kinds/sessionInput'
import { installOutboxCore } from '../../../helpers/sessionInputOutbox'

const transcript = vi.hoisted(() => ({ commands: undefined as ChatCommands | undefined, pendingMessages: undefined as unknown }))
const auth = vi.hoisted(() => ({ owner: 'draft-owner-a' }))
const rpc = vi.hoisted(() => ({ invoke: vi.fn(() => new Promise(() => undefined)) }))
vi.mock('../../../../apps/desktop/src/lib/supabase', async (original) => ({ ...await original<typeof import('../../../../apps/desktop/src/lib/supabase')>(), getCurrentAuthUserId: async () => auth.owner }))
vi.mock('../../../../apps/desktop/src/mobile/local-agent/phoneHostRpc', () => ({ invokePhoneHost: rpc.invoke }))
vi.mock('../../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({
  SessionpageRpcError: class SessionpageRpcError extends Error {}, machineAppVersion: () => null,
  fetchSessionOptions: vi.fn(() => new Promise(() => undefined)), setSessionOption: vi.fn(),
}))

vi.mock('../../../../apps/desktop/src/components/assistant-ui/session-transcript-view.aui', () => ({ SessionTranscriptView: (props: { composerContent: import('react').ReactNode; commands: ChatCommands; pendingMessages: unknown }) => { transcript.commands = props.commands; transcript.pendingMessages = props.pendingMessages; return createElement('div', {}, props.composerContent) } }))

import { SessionConversation } from '../../../../apps/desktop/src/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '../../../../apps/desktop/src/components/session-watch/agent-watch-store'
import { phoneSessionSendKey, readPhoneSessionSend, restorePhoneSessionDraft } from '../../../../apps/desktop/src/mobile/local-agent/phoneSessionSend'

let harness: ReturnType<typeof createReactHarness>
const oldScroll = Element.prototype.scrollTo
const input = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
const draft = () => { const field = input(); return field ? readComposer(field) : null }
const recovery = () => harness.container.querySelector<HTMLElement>('[data-testid="phone-session-draft-recovery"]')
const retry = () => harness.container.querySelector<HTMLElement>('[data-testid="phone-session-retry-original"]')!
/** A record an earlier build left for a send its host never confirmed; nothing writes one now. */
function leaveUnconfirmed(text: string) {
  const clientRequestId = crypto.randomUUID()
  const key = phoneSessionSendKey(auth.owner, 'phone-draft', 'task-draft')
  localStorage.setItem(key, JSON.stringify({ version: 1, id: clientRequestId, text }))
  return { clientRequestId, key, text }
}
async function show(onSend = async (_text: string) => undefined) {
  await renderWithAppProviders(harness, createNode(SessionConversation, {
    timeline: emptyAgentWatchTimeline(), deviceId: 'phone-draft', sessionId: 'task-draft', phoneHost: true,
    agentName: 'Test agent', agentUserId: 'phone-agent', sessionRuntime: 'acp', respondingItemId: null, onRespond: () => undefined, onSend,
    agentWorking: false, onStop: () => undefined, stopping: false, onLoadOlder: async () => undefined,
  }), { auth: { id: auth.owner } })
}
let core: ReturnType<typeof installOutboxCore> | undefined
beforeEach(() => {
  stubVisibleIntersection()
  localStorage.clear(); auth.owner = 'draft-owner-a'; rpc.invoke.mockReset(); rpc.invoke.mockImplementation(() => new Promise(() => undefined)); harness = createReactHarness()
  Element.prototype.scrollTo = () => undefined
})
afterEach(() => {
  harness.cleanup(); Element.prototype.scrollTo = oldScroll; vi.unstubAllGlobals()
  core?.dispose(); core = undefined
  Object.assign(outboxState(), { accountId: null, rows: EMPTY, valid: () => false })
})

it.each([false, true])('keeps phone history stable while typing with rejected input %s, preserving retry and edit actions', async rejected => {
  // The window's one outbox: a retry is its retry of that id, never a drain of everything (kick).
  core = installOutboxCore({ accountId: auth.owner })
  const retry = vi.spyOn(core.outbox, 'retry').mockResolvedValue(undefined)
  const flush = vi.spyOn(core.outbox, 'kick')
  Object.assign(outboxState(), { accountId: auth.owner, valid: () => true,
    rows: rejected ? [{ id: 'refused', accountId: auth.owner, deviceId: 'phone-draft', sessionId: 'task-draft',
      text: '原消息', createdAt: 1, admission: 'rejected', failure: { code: 'send-failed', message: 'Archived task' } }] : EMPTY })
  await show()
  await waitForCondition(() => !!input(), 'actual composer mounted')
  const commands = transcript.commands
  const pendingMessages = transcript.pendingMessages
  await act(async () => { writeComposer(input(), '继续写新的内容') })
  expect(draft()).toBe('继续写新的内容')
  expect(transcript.commands).toBe(commands)
  expect(transcript.pendingMessages).toBe(pendingMessages)
  await act(async () => { transcript.commands?.onRetrySend?.(rejected ? 'refused' : 'ordinary-failure') })
  if (rejected) {
    expect(retry).toHaveBeenCalledExactlyOnceWith('refused')
    expect(flush).not.toHaveBeenCalled()
    await act(async () => { transcript.commands?.onEditMessage?.({ itemId: 'refused' }) })
    expect(transcript.commands?.editingMessage?.text).toBe('原消息')
    await act(async () => { transcript.commands?.editingMessage?.onChange('修改后的原消息') })
    expect(transcript.commands?.editingMessage?.text).toBe('修改后的原消息')
    await act(async () => { transcript.commands?.editingMessage?.onCancel() })
    expect(transcript.commands?.editingMessage).toBeUndefined()
  } else {
    expect(retry).toHaveBeenCalledExactlyOnceWith('ordinary-failure')
    expect(flush).not.toHaveBeenCalled()
  }
})

describe('the existing phone task composer recovers an unacknowledged send', () => {
  it('restores the actual empty input without replay, then an explicit retry keeps the original id', async () => {
    const original = leaveUnconfirmed('原来写了很长的任务内容')
    const accepted = vi.fn().mockResolvedValue({ accepted: true })
    rpc.invoke.mockImplementation((...args: unknown[]) => args[1] === 'sessionTimeline.sessionSend' ? accepted(...args) : new Promise(() => undefined))
    const ordinarySend = vi.fn(async () => undefined)
    await show(ordinarySend)
    await waitForCondition(() => draft() === original.text, 'actual composer restored')
    expect(accepted).not.toHaveBeenCalled()
    expect(recovery()?.textContent).toContain('查看原消息')
    await clickElement(retry())
    await waitForCondition(() => recovery() === null, 'acknowledged outbox removed')
    expect(accepted).toHaveBeenCalledTimes(1)
    expect(ordinarySend).not.toHaveBeenCalled()
    expect(accepted.mock.calls[0][2][0].clientRequestId).toBe(original.clientRequestId)
    expect(draft()).toBe('')
  })

  it('preserves newly typed words and lets the saved original be retried separately', async () => {
    const accepted = vi.fn().mockResolvedValue({ accepted: true })
    rpc.invoke.mockImplementation((...args: unknown[]) => args[1] === 'sessionTimeline.sessionSend' ? accepted(...args) : new Promise(() => undefined))
    await show()
    await waitForCondition(() => !!input(), 'actual composer mounted')
    await act(async () => {
      writeComposer(input(), '我正在写的新内容')
    })
    let original!: ReturnType<typeof leaveUnconfirmed>
    await act(async () => {
      original = leaveUnconfirmed('之前未确认的原稿')
      window.dispatchEvent(new StorageEvent('storage', { key: original.key }))
    })
    await waitForCondition(() => !!retry(), 'saved original offers retry')
    expect(draft()).toBe('我正在写的新内容')
    expect(recovery()?.textContent).toContain('之前未确认的原稿')
    await clickElement(retry())
    expect(accepted.mock.calls[0][2][0].clientRequestId).toBe(original.clientRequestId)
    expect(draft()).toBe('我正在写的新内容')
  })

  it('does not restore another account record and removes only its own untouched injected text on account change', async () => {
    leaveUnconfirmed('属于账号A的原稿')
    await show()
    await waitForCondition(() => draft() === '属于账号A的原稿', 'owner A restored')
    auth.owner = 'draft-owner-b'
    await show()
    await waitForCondition(() => recovery() === null && draft() === '', 'owner B sees no owner A draft')
    expect(readPhoneSessionSend('draft-owner-a', 'phone-draft', 'task-draft')?.text).toBe('属于账号A的原稿')
    expect(readPhoneSessionSend('draft-owner-b', 'phone-draft', 'task-draft')).toBeNull()
  })

  it('keeps a corrupt record and shows a readable error without making a request', async () => {
    localStorage.setItem(phoneSessionSendKey(auth.owner, 'phone-draft', 'task-draft'), '{broken')
    const onSend = vi.fn(async () => undefined)
    await show(onSend)
    await waitForCondition(() => !!recovery()?.querySelector('[role="alert"]'), 'corrupt recovery failure visible')
    expect(onSend).not.toHaveBeenCalled()
    expect(localStorage.getItem(phoneSessionSendKey(auth.owner, 'phone-draft', 'task-draft'))).toBe('{broken')
  })

  it('does not overwrite whitespace or selected attachments when deciding whether a composer is empty', () => {
    const setText = vi.fn()
    expect(restorePhoneSessionDraft({ getState: () => ({ text: ' ', attachments: [] }), setText }, 'old')).toBe(false)
    expect(restorePhoneSessionDraft({ getState: () => ({ text: '', attachments: [{}] }), setText }, 'old')).toBe(false)
    expect(setText).not.toHaveBeenCalled()
  })
})

it('opens phone sender names through the same shell adapter with real session and user identities', async () => {
  await show()
  expect(transcript.commands?.onOpenSender).toBe(openMessageSender)
  expect(transcript.commands?.conversationAgentSession?.()).toBe('task-draft')
  expect(transcript.commands?.conversationAgentUserId?.()).toBe('phone-agent')
})
