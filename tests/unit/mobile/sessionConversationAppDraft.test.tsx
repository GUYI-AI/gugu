// @vitest-environment jsdom
import { act, createElement, useEffect, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../support/testHarness'
import { readComposer, writeComposer } from '../../support/composerEditor'
import { stubVisibleIntersection } from '../../support/visibleIntersection'
import type { LifeView } from '../../../apps/desktop/src/session/shared/core/sessions/session-life'
const sendNotices = vi.hoisted(() => new Map<string | number, string>())
vi.mock('sonner', () => {
  let sequence = 0
  const show = (title: string, options?: { id?: string }) => { const id = options?.id ?? ++sequence; sendNotices.set(id, title); return id }
  return { toast: Object.assign(show, { error: show, info: show, success: show, warning: show, dismiss: (id: string | number) => sendNotices.delete(id) }) }
})
vi.mock('../../../apps/desktop/src/lib/loading/LoadingIndicator', () => ({ LoadingIndicator: () => null }))
vi.mock('../../../apps/desktop/src/components/markdown/Markdown', () => ({ Markdown: ({ content }: { content: string }) => <span>{content}</span> }))
const lifeRead = vi.hoisted(() => vi.fn())
const hostActions = vi.hoisted(() => ({
  retry: vi.fn<(_sessionId: string, _inputId: string) => Promise<void>>(),
  discard: vi.fn<(_sessionId: string, _inputId: string) => Promise<void>>(),
  listeners: new Set<(view: LifeView) => void>(),
}))
const transcriptCommands = vi.hoisted(() => vi.fn())
const transcriptView = vi.hoisted(() => ({ setScrollMode: vi.fn(), openItem: vi.fn(() => false) }))
vi.mock('../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({
  SessionpageRpcError: class extends Error {}, machineAppVersion: () => null, fetchSessionOptions: vi.fn(() => new Promise(() => {})),
  setSessionOption: vi.fn(), fetchOlder: vi.fn(), onLinkChange: vi.fn(() => () => {}),
  onMachineEvent: vi.fn((_device: string, channel: { name: string }, listener: (view: LifeView) => void) => {
    if (channel.name === 'session:life-view') hostActions.listeners.add(listener)
    return () => { hostActions.listeners.delete(listener) }
  }),
  machineRpc: () => ({ sessions: { lifeView: lifeRead, lifeRetryUnknown: hostActions.retry, lifeDiscard: hostActions.discard } }),
}))
vi.mock('../../../apps/desktop/src/components/assistant-ui/session-transcript-view.aui', () => ({ SessionTranscriptView: (props: { composerContent: import('react').ReactNode; commands?: unknown; pendingMessages?: unknown; onReady?: (view: unknown) => void }) => {
  transcriptCommands(props.commands, props.pendingMessages)
  const [ready, setReady] = useState(false)
  const onReady = props.onReady
  useEffect(() => { const timer = setTimeout(() => { onReady?.(transcriptView); setReady(true) }, 20); return () => clearTimeout(timer) }, [onReady])
  return ready ? createElement('div', {}, props.composerContent) : null
} }))

import { SessionConversation } from '../../../apps/desktop/src/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '../../../apps/desktop/src/components/session-watch/agent-watch-store'
import { state, changed, EMPTY } from '../../../apps/desktop/src/lib/outbox/kinds/sessionInput'
import { installOutboxCore } from '../../helpers/sessionInputOutbox'
import { SessionInputQueue } from '../../../apps/desktop/src/components/chat/SessionInputQueue'
import * as attachmentEndpoint from '../../../apps/desktop/src/lib/attachmentsEndpoint'
import * as sessionPublication from '../../../apps/desktop/src/lib/sessionPublication'
import { thisDeviceId } from '../../../apps/desktop/src/store/thisDevice'
import { chatService } from '../../../apps/desktop/src/lib/chat'
import { translateSessionMessage } from '../../../apps/desktop/src/session/renderer/localization/locale-store'
const UPLOADED = '83f78a54-dd2e-464e-a3f2-63830653f64c'
let harness: ReturnType<typeof createReactHarness>
let core: ReturnType<typeof installOutboxCore> | undefined
const oldScroll = Element.prototype.scrollTo
const oldWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth')!
beforeEach(() => { sendNotices.clear(); Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 }); harness = createReactHarness(); stubVisibleIntersection(); Element.prototype.scrollTo = () => undefined })
afterEach(() => { Object.defineProperty(window, 'innerWidth', oldWidth); harness.cleanup(); vi.restoreAllMocks(); Element.prototype.scrollTo = oldScroll; vi.unstubAllGlobals();
  core?.dispose(); core = undefined
  Object.assign(state(), { accountId: null, rows: EMPTY, valid: () => false }); changed(); lifeRead.mockReset(); transcriptView.setScrollMode.mockClear()
  hostActions.retry.mockReset(); hostActions.discard.mockReset(); hostActions.listeners.clear()
})
it('puts each App draft in the real task composer once, preserving human edits and sending nothing', async () => {
  const onSend = vi.fn(), applied = vi.fn()
  const timeline = emptyAgentWatchTimeline()
  const render = (draft?: { text: string }) => renderWithAppProviders(harness, createNode(SessionConversation, {
    timeline, deviceId: 'desktop', sessionId: 'task', agentName: 'Test agent', sessionRuntime: 'acp', draft, onDraftApplied: applied,
    respondingItemId: null, onRespond: vi.fn(), onSend, pendingSends: [], sending: false, agentWorking: false,
    onStop: vi.fn(), stopping: false, onLoadOlder: async () => undefined,
  }))
  const field = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
  const first = { text: 'Review the deck' }
  await render(first)
  await waitForCondition(() => !!field() && readComposer(field()) === first.text, 'the App draft is in the composer')
  await render(first)
  expect(readComposer(field())).toBe(first.text)
  await act(async () => writeComposer(field(), 'My existing notes'))
  await render({ text: 'Check slide 3' })
  await vi.waitFor(() => expect(readComposer(field())).toBe('My existing notes\nCheck slide 3'))
  expect(applied).toHaveBeenCalledTimes(2)
  expect(onSend).not.toHaveBeenCalled()
  expect(lifeRead).not.toHaveBeenCalled()
})

it('keeps the running task Send action until its local outbox commit resolves', async () => {
  // A successful local commit belongs to the active sender account.
  Object.assign(state(), { accountId: 'owner', valid: () => true })
  let commit!: () => void
  const onSend = vi.fn(() => new Promise<void>(resolve => { commit = resolve }))
  const onStop = vi.fn()
  await renderWithAppProviders(harness, createNode(SessionConversation, {
    timeline: emptyAgentWatchTimeline(), deviceId: 'desktop', sessionId: 'send-state-1451', agentName: 'Test agent', sessionRuntime: 'acp',
    respondingItemId: null, onRespond: vi.fn(), onSend, pendingSends: [], sending: false, agentWorking: true,
    onStop, stopping: false, onLoadOlder: async () => undefined,
  }))
  const field = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
  const send = () => harness.container.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')
  const stop = () => harness.container.querySelector('[data-composer-action="stop"]')
  await waitForCondition(() => !!field(), 'task composer ready')
  expect(stop()).not.toBeNull()
  await act(async () => writeComposer(field(), 'one queued intent'))
  expect(send()?.disabled).toBe(false)
  await act(async () => { send()!.click(); send()!.click(); send()!.click() })
  await waitForCondition(() => onSend.mock.calls.length === 1, 'task reaches local outbox')
  expect(transcriptView.setScrollMode).toHaveBeenCalledExactlyOnceWith({ kind: 'tail' })
  // The reader can leave while this commit is pending; success cannot restore following.
  transcriptView.setScrollMode.mockClear()
  // The draft retains custody until onSend confirms the durable outbox commit.
  expect(readComposer(field())).toBe('one queued intent')
  expect(send()?.disabled).toBe(true)
  expect(stop()).toBeNull()
  expect(onStop).not.toHaveBeenCalled()
  await act(async () => commit())
  expect(readComposer(field())).toBe('')
  expect(transcriptView.setScrollMode).not.toHaveBeenCalled()
  expect(stop()).not.toBeNull()
  expect(onStop).not.toHaveBeenCalled()
})

it('keeps later edits in the composer when the earlier submission commits', async () => {
  Object.assign(state(), { accountId: 'owner', valid: () => true })
  const commit = Promise.withResolvers<void>()
  const onSend = vi.fn(() => commit.promise)
  await renderWithAppProviders(harness, createNode(SessionConversation, {
    timeline: emptyAgentWatchTimeline(), deviceId: 'desktop', sessionId: 'late-composer-edit', agentName: 'Test agent', sessionRuntime: 'acp',
    respondingItemId: null, onRespond: vi.fn(), onSend, pendingSends: [], sending: false, agentWorking: false,
    onStop: vi.fn(), stopping: false, onLoadOlder: async () => undefined,
  }))
  const field = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
  await waitForCondition(() => !!field(), 'task composer ready')
  await act(async () => writeComposer(field(), 'first input'))
  await act(async () => harness.container.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')!.click())
  expect(onSend).toHaveBeenCalledExactlyOnceWith('first input', undefined)
  await act(async () => writeComposer(field(), 'next input'))
  await act(async () => { commit.resolve() })
  expect(readComposer(field())).toBe('next input')
})


it('does not republish transcript commands while typing or clearing a phone draft', async () => {
  const onSend = vi.fn(async () => {})
  const props = {
    timeline: emptyAgentWatchTimeline(), deviceId: 'desktop', sessionId: 'stable-commands-1451', agentName: 'Test agent', sessionRuntime: 'acp' as const,
    respondingItemId: null, onRespond: vi.fn(), onSend, pendingSends: [], sending: false, agentWorking: false,
    onStop: vi.fn(), stopping: false, onLoadOlder: async () => undefined,
  }
  await renderWithAppProviders(harness, createNode(SessionConversation, props))
  const field = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
  await waitForCondition(() => !!field(), 'phone composer ready')
  const original = transcriptCommands.mock.lastCall![0]
  const originalPending = transcriptCommands.mock.lastCall![1]
  transcriptCommands.mockClear()
  await act(async () => writeComposer(field(), 'typing a message'))
  await act(async () => writeComposer(field(), 'typing a longer message'))
  await act(async () => harness.container.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')!.click())
  expect(onSend).toHaveBeenCalledTimes(1)
  expect(transcriptCommands.mock.calls.length).toBeGreaterThan(0)
  for (const [commands, pending] of transcriptCommands.mock.calls) { expect(commands).toBe(original); expect(pending).toBe(originalPending) }
  const replacementStop = vi.fn()
  await renderWithAppProviders(harness, createNode(SessionConversation, { ...props, onStop: replacementStop }))
  const updated = transcriptCommands.mock.lastCall![0] as { onStop: () => void }
  updated.onStop()
  expect(replacementStop).toHaveBeenCalledTimes(1)
})

it.each([
  ['still retried: one sending ring, its reason in the tooltip', undefined],
  ['refused by its host: failed with its resend in place', 'rejected'],
] as const)('a queued input whose send failed is %s', async (_, admission) => {
  const failure = { code: 'send-failed' as const, message: 'Provider login expired' }
  const input = { id: 'failed-local', accountId: 'owner', deviceId: 'desktop', sessionId: 'failure-1451', text: 'queued intent', createdAt: 1, queued: true, failure,
    ...(admission ? { admission } : {}) }
  core = installOutboxCore({ accountId: 'owner' })
  const retryInput = vi.spyOn(core.outbox, 'retry').mockResolvedValue(undefined)
  Object.assign(state(), { accountId: 'owner', rows: [input], valid: () => true })
  lifeRead.mockResolvedValue({ sessionId: 'failure-1451', version: 1, kind: 'ready', pending: { count: 0, items: [] } })
  await renderWithAppProviders(harness, createNode(SessionConversation, {
    timeline: emptyAgentWatchTimeline(), deviceId: 'desktop', sessionId: 'failure-1451', agentName: 'Test agent', sessionRuntime: 'acp',
    respondingItemId: null, onRespond: vi.fn(), onSend: vi.fn(), pendingSends: [], sending: false, agentWorking: true,
    onStop: vi.fn(), stopping: false, onLoadOlder: async () => undefined,
    footerNotice: createNode(SessionInputQueue, { sessionId: 'failure-1451', waitingForConnection: false }),
  }))
  await waitForCondition(() => !!harness.container.querySelector('[data-testid="prompt-editor"]'), 'phone composer ready')
  expect(harness.container.querySelector('[data-queued-prompt-id="failed-local"]')).toBeNull()
  expect(state().rows).toEqual([input])
  const row = harness.container.querySelector('[data-native-input-id="failed-local"]')!
  if (!admission) {
    expect(row.querySelector('[data-send-state="sending"] title')?.textContent).toContain(translateSessionMessage('transcript.waitingSendInterrupted'))
    expect(row.querySelector('[role="alert"], button')).toBeNull()
    return
  }
  const status = row.querySelector('[data-send-state="failed"]')
  expect(status?.textContent).toContain(failure.message)
  expect(row.querySelector('[data-send-state="sending"]')).toBeNull()
  const retry = [...status!.querySelectorAll('button')].find(button => button.textContent === translateSessionMessage('transcript.retrySend'))!
  await act(async () => retry.click())
  expect(retryInput).toHaveBeenCalledExactlyOnceWith(input.id)
})

it('phone task submission retries replace one failure and success leaves another task failure intact', async () => {
  Object.assign(state(), { accountId: 'owner', valid: () => true })
  const sendA = vi.fn().mockRejectedValue(new Error('storage refused')), sendB = vi.fn().mockRejectedValue(new Error('storage refused'))
  const props = { timeline: emptyAgentWatchTimeline(), deviceId: 'desktop', agentName: 'Test agent', sessionRuntime: 'acp' as const,
    respondingItemId: null, onRespond: vi.fn(), pendingSends: [], sending: false, agentWorking: false,
    onStop: vi.fn(), stopping: false, onLoadOlder: async () => undefined }
  await renderWithAppProviders(harness, <><SessionConversation {...props} sessionId="notice-task-a" onSend={sendA} />
    <SessionConversation {...props} sessionId="notice-task-b" onSend={sendB} /></>)
  const fields = () => harness.container.querySelectorAll<HTMLElement>('[data-testid="prompt-editor"]')
  const send = async (index: number) => {
    // When a task clears its draft, its Send becomes Attach. Find Send in the task still being tested.
    const button = () => fields()[index]?.closest('[data-slot="composer"]')
      ?.querySelector<HTMLButtonElement>('button[data-phone-send][aria-label="发送消息"]')
    await waitForCondition(() => !!button() && !button()!.disabled, 'this task can submit')
    await act(async () => button()!.click())
  }
  await waitForCondition(() => fields().length === 2, 'both real phone composers ready')
  await act(async () => { writeComposer(fields()[0], 'same words'); writeComposer(fields()[1], 'same words') })
  await send(0); await send(1)
  expect(sendNotices.size).toBe(2)
  await send(0); expect(sendNotices.size).toBe(2)
  sendA.mockResolvedValue(undefined)
  await send(0)
  expect(sendNotices.size).toBe(1)
  expect(readComposer(fields()[0])).toBe('')
  expect(readComposer(fields()[1])).toBe('same words')
  await act(async () => writeComposer(fields()[1], 'a new message'))
  sendB.mockResolvedValue(undefined); await send(1)
  expect(sendA).toHaveBeenCalledTimes(3)
  expect(sendB.mock.calls.map(([draft]) => draft)).toEqual(['same words', 'a new message'])
  expect(sendNotices.size).toBe(1)
})

it('the phone pre-send guard and the successful submission share one retained submission notice', async () => {
  Object.assign(state(), { accountId: 'owner', valid: () => true })
  const onSend = vi.fn(async () => {}), before = vi.fn<() => void>(() => { throw new Error('not ready') })
  await renderWithAppProviders(harness, createNode(SessionConversation, {
    timeline: emptyAgentWatchTimeline(), deviceId: 'desktop', sessionId: 'notice-guard', agentName: 'Test agent', sessionRuntime: 'acp',
    respondingItemId: null, onRespond: vi.fn(), onSend, onBeforeSend: before, pendingSends: [], sending: false, agentWorking: false,
    onStop: vi.fn(), stopping: false, onLoadOlder: async () => undefined,
  }))
  const field = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
  await waitForCondition(() => !!field(), 'real phone composer ready')
  await act(async () => writeComposer(field(), 'retained words'))
  const send = () => act(async () => harness.container.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')!.click())
  await send(); await send()
  expect(sendNotices.size).toBe(1); expect(onSend).not.toHaveBeenCalled()
  before.mockImplementation(() => {})
  await send()
  expect(onSend).toHaveBeenCalledTimes(1); expect(sendNotices.size).toBe(0)
})

it('adding a file creates a new submission without settling the earlier text-only failure', async () => {
  Object.assign(state(), { accountId: 'owner', valid: () => true })
  vi.spyOn(sessionPublication, 'getRendererSession').mockReturnValue({ user: { id: 'owner' } } as NonNullable<ReturnType<typeof sessionPublication.getRendererSession>>)
  vi.spyOn(chatService, 'getOrCreateDM').mockResolvedValue('agent-dm')
  vi.spyOn(attachmentEndpoint, 'placeFolderFile').mockImplementation(async file => ({ itemId: UPLOADED, name: file.name }))
  const onSend = vi.fn<(text: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error('first refused')).mockResolvedValue(undefined)
  await renderWithAppProviders(harness, createNode(SessionConversation, {
    timeline: emptyAgentWatchTimeline(), deviceId: 'desktop', sessionId: 'attachment-intent', agentUserId: 'agent', agentName: 'Test agent', sessionRuntime: 'acp',
    respondingItemId: null, onRespond: vi.fn(), onSend, pendingSends: [], sending: false, agentWorking: false,
    onStop: vi.fn(), stopping: false, onLoadOlder: async () => undefined,
  }))
  const field = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
  const send = () => act(async () => harness.container.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')!.click())
  await waitForCondition(() => !!field(), 'phone composer ready')
  await act(async () => writeComposer(field(), 'unchanged words'))
  await send(); expect(sendNotices.size).toBe(1)
  const picker = harness.container.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['new attachment'], 'new.txt', { type: 'text/plain' })] })
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })))
  await send()
  expect(onSend.mock.calls[1][0]).toBe(`unchanged words\n\n[new.txt](gugu-file://${UPLOADED})`)
  expect(sendNotices.size).toBe(1)
})

it('settles only the discarded host input notice when the real life event removes its unknown row', async () => {
  Object.assign(state(), { accountId: 'owner', valid: () => true })
  const sessionId = 'host-discard-notice'
  const view = (version: number, ids: string[]): LifeView => ({ sessionId, version, kind: 'ready', stage: null,
    hold: null, failure: null, lastExit: null, nativeSession: null, pending: { count: 0,
      items: ids.map((messageId, seq) => ({ seq, messageId, preview: messageId, text: messageId,
        kind: 'session-direct', state: 'unknown', discardable: true, resendable: true, failure: null })) } })
  // A read timeline (it has a cursor): unknown receipts are resolved against it, then shown.
  await renderWithAppProviders(harness, createNode(SessionConversation, {
    timeline: { ...emptyAgentWatchTimeline(), cursor: { epoch: 'e', seq: 0 } }, deviceId: 'desktop', sessionId, agentName: 'Test agent', sessionRuntime: 'acp',
    respondingItemId: null, onRespond: vi.fn(), onSend: vi.fn(), pendingSends: [], sending: false, agentWorking: false,
    onStop: vi.fn(), stopping: false, onLoadOlder: async () => undefined,
  }))
  await waitForCondition(() => hostActions.listeners.size > 0, 'real host life subscription ready')
  await act(async () => { for (const listener of hostActions.listeners) listener(view(1, ['host-a', 'host-b'])) })
  const pending = () => (transcriptCommands.mock.lastCall![1] as { id: string }[]).map(input => input.id)
  await waitForCondition(() => pending().length === 2, 'both actual host rows projected')
  const commands = () => transcriptCommands.mock.lastCall![0] as import('@gugu/session-chat-ui').ChatCommands
  hostActions.retry.mockRejectedValue(new Error('host retry refused'))
  await act(async () => { commands().onRetrySend!('host-a'); commands().onRetrySend!('host-b') })
  await vi.waitFor(() => expect(sendNotices.size).toBe(2))
  hostActions.discard.mockRejectedValueOnce(new Error('host discard refused'))
  await act(async () => commands().onDiscardSend!('host-a'))
  expect(sendNotices.size).toBe(2); expect(pending()).toEqual(['host-a', 'host-b'])
  hostActions.discard.mockImplementation(async (_sessionId, id) => {
    for (const listener of hostActions.listeners) listener(view(2, ['host-b']))
    expect(id).toBe('host-a')
  })
  await act(async () => commands().onDiscardSend!('host-a'))
  await vi.waitFor(() => expect(pending()).toEqual(['host-b']))
  expect(sendNotices.size).toBe(1)
  expect(hostActions.discard.mock.calls).toEqual([[sessionId, 'host-a'], [sessionId, 'host-a']])
})


it('does not query ACP-only options for a PTY conversation (#3374)', async () => {
  const { fetchSessionOptions } = await import('../../../apps/desktop/src/components/session-watch/sessionpage-rpc');
  vi.mocked(fetchSessionOptions).mockClear();
  await renderWithAppProviders(harness, createNode(SessionConversation, {
    deviceId: 'machine', sessionId: 'pty-3374', local: false, mobile: true, sessionRuntime: 'pty',
    agentName: 'Claude Code', machineLabel: 'Test host', respondingItemId: null, onRespond: vi.fn(),
    onSend: vi.fn(), pendingSends: [], sending: false, agentWorking: false, stopping: false,
    timeline: emptyAgentWatchTimeline(), onStop: vi.fn(), onLoadOlder: async () => undefined,
  }));
  expect(fetchSessionOptions).not.toHaveBeenCalled();
});

it('restores a late denial failure to the original phone task without overwriting either draft', async () => {
  Object.assign(state(), { accountId: 'owner', valid: () => true })
  const drafts: Record<string, string> = { 'session:desktop/A': 'keep A', 'session:desktop/B': 'keep B' }
  const pending = Promise.withResolvers<never>()
  const onRespond = vi.fn(() => pending.promise)
  const show = (sessionId: string) => {
    const timeline = emptyAgentWatchTimeline()
    if (sessionId === 'A') timeline.settlements = { ask: {
      itemId: 'ask', state: 'pending', optionId: null, resolvedAt: null, resolvedBy: null,
      origin: { source: 'app-install', payload: { request: { manifest: { name: 'Reader' } } } },
      options: [{ optionId: 'decline', name: 'Decline', kind: 'reject_once' }],
    } }
    return renderWithAppProviders(harness, createNode(SessionConversation, {
      key: sessionId, timeline, deviceId: 'desktop', sessionId, agentName: 'Test agent', sessionRuntime: 'acp',
      respondingItemId: null, onRespond, onSend: vi.fn(), pendingSends: [], sending: false, agentWorking: true,
      onStop: vi.fn(), stopping: false, onLoadOlder: async () => undefined,
    }), { chat: { drafts, setDraft: (id, update) => { drafts[id] = typeof update === 'function' ? update(drafts[id] ?? '') : update } } })
  }
  await show('A')
  const input = () => harness.container.querySelector<HTMLTextAreaElement>('textarea')!
  await waitForCondition(() => !!input(), 'denial note field')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), '/clear')
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => harness.container.querySelector<HTMLButtonElement>('[data-approval="deny-and-send"]')!.click())
  expect(onRespond).toHaveBeenCalledTimes(1)
  await show('B')
  await act(async () => pending.reject(Object.assign(new Error('busy'), { code: 'note_not_sent' })))
  expect(drafts).toEqual({ 'session:desktop/A': 'keep A\n/clear', 'session:desktop/B': 'keep B' })
})

const localDevice = vi.hoisted(() => ({ id: null as string | null, listeners: new Set<() => void>() }))
vi.mock('../../../apps/desktop/src/platform', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../apps/desktop/src/platform')>()
  return { ...actual, platform: { ...actual.platform,
    getLocalDeviceSelfSnapshot: async () => localDevice.id ? { device_id: localDevice.id } : null,
    subscribeLocalDeviceIdentified: (fn: () => void) => { localDevice.listeners.add(fn); return () => localDevice.listeners.delete(fn) },
  } }
})
let terminalMachine: string | null
let restoreRefused: (text: string) => void
it.each(['remote', 'local before rejection', 'local after rejection', 'account changed'])(
  'returns a refused terminal note to its original editable PTY once after switching sessions: %s', async order => {
  terminalMachine = order === 'remote' ? 'desktop' : null
  localDevice.id = null
  const identify = () => act(async () => {
    localDevice.id = 'desktop'
    for (const listener of localDevice.listeners) listener()
  })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.assign(state(), { accountId: 'owner', valid: () => true })
  const drafts: Record<string, string> = { 'session:desktop/A': 'keep A', 'session:desktop/B': 'keep B' }
  const chat = { drafts, setDraft: (id: string, update: string | ((text: string) => string)) => {
    drafts[id] = typeof update === 'function' ? update(drafts[id] ?? '') : update
  } }
  // Keep the original band's callback even after switching away from its panel.
  vi.doMock('@renderer/features/apps/use-session-host-ask', () => ({
    useHostAskBand: (_id: string, _session: unknown, _held: unknown, restore: (text: string) => void) => {
      restoreRefused = restore
      return null
    },
  }))
  vi.doMock('@renderer/features/sessions/session-view-context', () => ({
    useSessionViewContext: () => ({ sessionId: 'A' }), useSessions: () => ({ ptySessions: new Map() }),
    useWorkspaceViewModel: () => ({}),
  }))
  vi.doMock('@renderer/features/tabs/pane-context', () => ({ usePaneContext: () => ({ pane: { resolvedTabs: [] } }) }))
  vi.doMock('@renderer/features/sessions/pane-selectors', () => ({
    activeSessionResource: () => ({ store: { data: { id: 'A', projectId: 'p' } } }), activeSessionId: () => 'A',
  }))
  vi.doMock('@renderer/features/sessions/hooks/use-is-active-session', () => ({ useIsActiveSession: () => false }))
  vi.doMock('@renderer/features/sessions/hooks/use-mark-seen-when-shown', () => ({ useMarkSeenWhenShown: () => {} }))
  vi.doMock('@renderer/features/settings/use-app-settings-key', () => ({ useAppSettingsKey: () => ({ settings: {} }) }))
  vi.doMock('@renderer/features/sessions/context-bar/context-bar', () => ({ ContextBar: () => null }))
  vi.doMock('@renderer/features/sessions/use-session-startup-failure', () => ({ useSessionStartupFailure: () => null }))
  vi.doMock('@renderer/features/automations/use-session-schedules', () => ({ useSessionSchedules: () => null }))
  vi.doMock('@renderer/features/sessions/session-schedule-chip', () => ({ scheduleSlotShown: () => false }))
  vi.doMock('@renderer/features/apps/session-host-question', () => ({ SessionHostQuestion: () => null }))
  vi.doMock('@renderer/features/apps/session-password-request', () => ({ SessionPasswordRequest: () => null }))
  vi.doMock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => terminalMachine } }))
  vi.doMock('@renderer/lib/pty/pane-sizing-context', () => ({ PaneSizingContextProvider: () => null }))
  vi.doMock('@renderer/lib/pty/pty-pane', () => ({ PtyPane: () => null }))
  vi.doMock('@renderer/lib/pty/use-terminal-search', () => ({ useTerminalFindBackend: () => null }))
  vi.doMock('@renderer/lib/ui/use-find-bar', () => ({ useFindBar: () => null }))
  const { SessionsPanel } = await import('../../../apps/desktop/src/session/renderer/features/sessions/sessions-panel')
  await renderWithAppProviders(harness, createNode(SessionsPanel, {}), { chat, auth: { id: 'owner' } })
  const refuse = restoreRefused
  const open = async (sessionId: string) => {
    await renderWithAppProviders(harness, createNode(SessionConversation, {
      key: sessionId, timeline: emptyAgentWatchTimeline(), deviceId: 'desktop', sessionId, agentName: 'Test agent',
      sessionRuntime: 'pty', respondingItemId: null, onRespond: vi.fn(), onSend: vi.fn(), pendingSends: [],
      sending: false, agentWorking: true, onStop: vi.fn(), stopping: false, onLoadOlder: async () => undefined,
    }), { chat, auth: { id: 'owner' } })
    const field = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
    await waitForCondition(() => !!field(), 'terminal timeline composer')
    return field()
  }
  const other = await open('B')
  if (order === 'local before rejection') {
    localDevice.id = 'desktop'
    await act(async () => { await thisDeviceId.reread() })
  }
  const watchers = state().listeners.size
  const feeds = localDevice.listeners.size
  await act(async () => { refuse('/clear') })
  if (order === 'account changed') {
    await act(async () => { Object.assign(state(), { accountId: 'other' }); changed() })
    expect(state().listeners.size).toBe(watchers)
    expect(localDevice.listeners.size).toBe(feeds)
    await act(async () => { Object.assign(state(), { accountId: 'owner' }); changed() })
    await identify()
    expect(drafts).toEqual({ 'session:desktop/A': 'keep A', 'session:desktop/B': 'keep B' })
    return
  }
  if (order === 'local after rejection') {
    expect(drafts['session:desktop/A']).toBe('keep A')
    await identify()
  }
  expect(drafts['session:desktop/A']).toBe('keep A\n/clear')
  expect(state().listeners.size).toBe(watchers)
  expect(localDevice.listeners.size).toBe(feeds)
  if (!terminalMachine) await act(async () => { await thisDeviceId.reread() }) // no second copy
  expect(drafts).toEqual({ 'session:desktop/A': 'keep A\n/clear', 'session:desktop/B': 'keep B' })
  expect(readComposer(other)).toBe('keep B')
  await renderWithAppProviders(harness, createNode(SessionsPanel, {}), { chat, auth: { id: 'owner' } })
  const draft = harness.container.querySelector<HTMLTextAreaElement>('textarea')!
  expect(draft?.value).toBe('keep A\n/clear')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, 'edited A\n/clear more')
    draft.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const editor = await open('A')
  expect(readComposer(editor)).toBe('edited A\n/clear more')
})
