// @vitest-environment jsdom
import type { ChatCommands } from '@gugu/session-chat-ui'
import { openMessageSender } from '../../../../apps/desktop/src/lib/openMessageSender'
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'
import { readComposer, writeComposer } from '../../../support/composerEditor'
import { stubVisibleIntersection } from '../../../support/visibleIntersection'
import { EMPTY, state as outboxState } from '../../../../apps/desktop/src/lib/outbox/kinds/sessionInput'
import { installOutboxCore } from '../../../helpers/sessionInputOutbox'

const transcript = vi.hoisted(() => ({ commands: undefined as ChatCommands | undefined, pendingMessages: undefined as unknown }))
vi.mock('../../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({
  SessionpageRpcError: class SessionpageRpcError extends Error {}, machineAppVersion: () => null,
  // A phone host's page reads the host's waiting messages (`useSessionLifeView`); this one holds none.
  machineRpc: () => ({ sessions: { lifeView: () => new Promise(() => undefined) } }),
  onMachineEvent: () => () => undefined, onLinkChange: () => () => undefined,
  fetchSessionOptions: vi.fn(() => new Promise(() => undefined)), setSessionOption: vi.fn(),
}))

vi.mock('../../../../apps/desktop/src/components/assistant-ui/session-transcript-view.aui', () => ({ SessionTranscriptView: (props: { composerContent: import('react').ReactNode; commands: ChatCommands; pendingMessages: unknown }) => { transcript.commands = props.commands; transcript.pendingMessages = props.pendingMessages; return createElement('div', {}, props.composerContent) } }))

import { SessionConversation } from '../../../../apps/desktop/src/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '../../../../apps/desktop/src/components/session-watch/agent-watch-store'

const OWNER = 'draft-owner-a'
let harness: ReturnType<typeof createReactHarness>
const oldScroll = Element.prototype.scrollTo
const input = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
async function show(onSend = async (_text: string) => undefined) {
  await renderWithAppProviders(harness, createNode(SessionConversation, {
    timeline: emptyAgentWatchTimeline(), deviceId: 'phone-draft', sessionId: 'task-draft', phoneHost: true,
    agentName: 'Test agent', agentUserId: 'phone-agent', sessionRuntime: 'acp', respondingItemId: null, onRespond: () => undefined, onSend,
    agentWorking: false, onStop: () => undefined, stopping: false, onLoadOlder: async () => undefined,
  }), { auth: { id: OWNER } })
}
let core: ReturnType<typeof installOutboxCore> | undefined
beforeEach(() => {
  stubVisibleIntersection()
  localStorage.clear(); harness = createReactHarness()
  Element.prototype.scrollTo = () => undefined
})
afterEach(() => {
  harness.cleanup(); Element.prototype.scrollTo = oldScroll; vi.unstubAllGlobals()
  core?.dispose(); core = undefined
  Object.assign(outboxState(), { accountId: null, rows: EMPTY, valid: () => false })
})

it.each([false, true])('keeps phone history stable while typing with rejected input %s, preserving retry and edit actions', async rejected => {
  // The window's one outbox: a retry is its retry of that id, never a drain of everything (kick).
  core = installOutboxCore({ accountId: OWNER })
  const retry = vi.spyOn(core.outbox, 'retry').mockResolvedValue(undefined)
  const flush = vi.spyOn(core.outbox, 'kick')
  Object.assign(outboxState(), { accountId: OWNER, valid: () => true,
    rows: rejected ? [{ id: 'refused', accountId: OWNER, deviceId: 'phone-draft', sessionId: 'task-draft',
      text: '原消息', createdAt: 1, admission: 'rejected', failure: { code: 'send-failed', message: 'Archived task' } }] : EMPTY })
  await show()
  await waitForCondition(() => !!input(), 'actual composer mounted')
  const commands = transcript.commands
  const pendingMessages = transcript.pendingMessages
  await act(async () => { writeComposer(input(), '继续写新的内容') })
  expect(readComposer(input())).toBe('继续写新的内容')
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

it('opens phone sender names through the same shell adapter with real session and user identities', async () => {
  await show()
  expect(transcript.commands?.onOpenSender).toBe(openMessageSender)
  expect(transcript.commands?.conversationAgentSession?.()).toBe('task-draft')
  expect(transcript.commands?.conversationAgentUserId?.()).toBe('phone-agent')
})
