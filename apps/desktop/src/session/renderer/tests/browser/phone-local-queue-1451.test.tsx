import { act, useCallback, useLayoutEffect, useState } from 'react'
import { afterEach, expect, it, onTestFailed, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { state, changed, EMPTY } from '@/lib/outbox/kinds/sessionInput'
import { chatStore, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { viewStateCache } from '@renderer/lib/stores/view-state-cache'
import { SessionInputQueue } from '@/components/chat/SessionInputQueue'
import { installOutboxCore } from '../../../../../../../tests/helpers/sessionInputOutbox'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import '@/styles/tokens.css'
import '@renderer/index.css'
import { readComposer, writeComposer } from '../../../../../../../tests/support/composerEditor'
import { ChatStoreProvider, useDraftStore, useDraftAttachmentsStore } from '@/store/chatContext'
import { phoneDraftTrace } from '../../../../../../../tests/support/phoneDraftTrace'
import type { LifeView } from '@shared/core/sessions/session-life'
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'

vi.mock('@/components/chat/useChatDraft', async original => {
  const actual = await original<typeof import('@/components/chat/useChatDraft')>()
  const { useCallback, useEffect, useLayoutEffect } = await import('react')
  const { phoneDraftTrace: trace } = await import('../../../../../../../tests/support/phoneDraftTrace')
  return { ...actual, useChatDraft: (...args: Parameters<typeof actual.useChatDraft>) => {
    const value = actual.useChatDraft(...args)
    trace.note('mirror.render', { text: value.text, setter: trace.id(value.setText), flush: trace.id(value.flush) })
    const setText = useCallback((update: Parameters<typeof value.setText>[0]) => {
      trace.note('onChange.enter', typeof update === 'string' ? update : 'functional', true)
      value.setText(update)
      trace.note('onChange.sync-mirror-return')
    }, [value.setText])
    useLayoutEffect(() => { trace.note('mirror.layout', value.text) }, [value.text])
    useEffect(() => {
      trace.note('flush-effect.setup', trace.id(value.flush))
      return () => { trace.note('flush-effect.cleanup', trace.id(value.flush), true) }
    }, [value.flush])
    return { ...value, setText }
  } }
})

const life = vi.hoisted(() => ({ view: null as LifeView | null }))
const queueWrite = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => null))
vi.mock('@/components/session-watch/sessionTimelineClient', async original => ({ ...(await original<object>()), changeConversationQueue: queueWrite }))

vi.mock('@gugu/core/cloud/config', async original => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({ chatView: 'double' }) } })
vi.mock('@/components/session-watch/sessionpage-rpc', async original => ({
  ...(await original<object>()), fetchSessionOptions: vi.fn(() => new Promise(() => {})),
  machineRpc: vi.fn(() => ({})), fetchBackgroundTasks: vi.fn(async () => []),
}))
vi.mock('@/components/session-watch/useSessionLifeView', () => ({ useSessionLifeView: () => ({ view: life.view, error: null, current: () => life.view }) }))

let harness: ReturnType<typeof createReactHarness>
let core: ReturnType<typeof installOutboxCore> | undefined
afterEach(() => {
  harness?.cleanup()
  phoneDraftTrace.end()
  const own = state()
  core?.dispose(); core = undefined
  own.accountId = null; own.rows = EMPTY; own.valid = () => false; changed()
  life.view = null
})

// A phone host says what waits as every host does: its life view, and the same rows in its timeline's queue.
it('shows a message waiting on a phone host once, in the queue above the composer', async () => {
  await page.viewport(390, 844)
  const timeline = { ...emptyAgentWatchTimeline(), queuedPrompts: [{ id: 'sent', text: 'waits for the other task' }] }
  life.view = { sessionId: 'session', version: 1, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, nativeSession: null,
    pending: { count: 1, items: [{ seq: 0, messageId: 'sent', text: 'waits for the other task', preview: 'waits for the other task', kind: 'ordinary', sentAt: 1, waits: true, state: 'queued', failure: null }] } }
  const own = state()
  own.accountId = 'owner'; own.rows = EMPTY; own.valid = () => true
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <SessionConversation timeline={timeline} deviceId="host" sessionId="session" agentName="Agent" phoneHost
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} })
  await until('it waits in the queue', () => !!harness.container.querySelector('[data-queued-prompt-id="sent"]')?.textContent?.includes('waits for the other task'))
  expect(harness.container.querySelectorAll('[data-queued-prompt-id]')).toHaveLength(1)
  expect(harness.container.querySelectorAll('[data-user-card]')).toHaveLength(0)
})

// A phone that has not updated gives no view, and its queue also lists what others sent it, in the words they travel in.
it('lists only the person\'s own words for a phone host without a view, and draws what others sent in the conversation', async () => {
  await page.viewport(390, 844)
  const delivery = renderDeliveryEnvelope({ route: 'session-direct', from: 'Remote sender', fromType: 'agent', fromId: 'session:sender', messageId: 'msg:incoming', at: 'now', content: 'Instruction from another agent' })
  const timeline = { ...emptyAgentWatchTimeline(), queuedPrompts: [{ id: 'other', text: delivery }, { id: 'mine', text: 'my own words' }] }
  const own = state()
  own.accountId = 'owner'; own.rows = EMPTY; own.valid = () => true
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <SessionConversation timeline={timeline} deviceId="host" sessionId="session" agentName="Agent" phoneHost
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} })
  await until('the delivery is drawn as received', () => !!harness.container.textContent?.includes('Remote sender'))
  expect([...harness.container.querySelectorAll('[data-queued-prompt-id]')].map(row => row.getAttribute('data-queued-prompt-id'))).toEqual(['mine'])
  expect(harness.container.textContent).not.toContain('gugu_delivery')
})

// A stop holds what others sent too: a host that gives its view lists it above the composer, as a computer does.
it('lists a delivery a phone host holds after a stop in the queue above the composer', async () => {
  await page.viewport(390, 844)
  const delivery = renderDeliveryEnvelope({ route: 'session-direct', from: 'Remote sender', fromType: 'agent', fromId: 'session:sender', messageId: 'msg:incoming', at: 'now', content: 'Instruction from another agent' })
  const timeline = { ...emptyAgentWatchTimeline(), queuedPrompts: [{ id: 'other', text: delivery }] }
  life.view = { sessionId: 'session', version: 1, kind: 'ready', stage: null, hold: 'user-stop', failure: null, lastExit: null, nativeSession: null,
    pending: { count: 1, items: [{ seq: 0, messageId: 'other', text: delivery, preview: delivery, kind: 'session-direct', sentAt: 1, held: true, state: 'queued', failure: null }] } }
  const own = state()
  own.accountId = 'owner'; own.rows = EMPTY; own.valid = () => true
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <SessionConversation timeline={timeline} deviceId="host" sessionId="session" agentName="Agent" phoneHost
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} })
  await until('the held delivery waits in the queue', () => !!harness.container.querySelector('[data-queued-prompt-id="other"]'))
  // A row the page only knows from the view is locked: nothing on it lets the person send it or take it back.
  expect(harness.container.querySelector('[data-queued-prompt-id="other"] [data-locked]')).toBeNull()
})

// A read taken before Save can arrive after it, still saying the message is being edited. The composer then has the draft put
// into it again, which is not the person typing.
it('writes nothing when a late read reopens a queued edit that was just saved', async () => {
  await page.viewport(390, 844)
  const own = state()
  own.accountId = 'owner'; own.rows = EMPTY; own.valid = () => true
  const edited = () => ({ id: 'sent', text: 'saved words', queueEdit: { draftText: 'saved words', originalDraftText: '' } })
  let read!: (prompts: ReturnType<typeof edited>[]) => void
  function Conversation() {
    const [queuedPrompts, setQueuedPrompts] = useState([edited()])
    read = setQueuedPrompts
    return <SessionConversation timeline={{ ...emptyAgentWatchTimeline(), queuedPrompts }} deviceId="host" sessionId="session" agentName="Agent" phoneHost
      sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
      onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />
  }
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <Conversation />, { contacts: {} })
  const save = page.getByRole('button', { name: translateSessionMessage('common.save'), exact: true })
  const saved = { kind: 'edit', id: 'sent', text: 'saved words', queueEdit: null }
  await save.click()
  await until('the save is written and edit mode ends', () => queueWrite.mock.calls.some(call => JSON.stringify(call[3]) === JSON.stringify(saved)) && !save.query())
  await act(async () => read([edited()]))
  await until('the late read reopens the edit', () => !!save.query())
  await act(async () => read([]))
  // Past the 300 ms a draft write waits.
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 600) }))
  expect(queueWrite.mock.calls.map(call => call[3])).toEqual([saved])
})

// The phone queues nothing of its own: a message sent while the agent works goes in now (the host inserts it, or stops
// the turn first), so its copy is in the conversation, never in the queue above the composer.
it('draws a message sent while the agent works in the conversation, never in the queue', async () => {
  await page.viewport(390, 844)
  const timeline = emptyAgentWatchTimeline()
  const own = state()
  own.accountId = 'owner'; own.rows = EMPTY; own.valid = () => true
  const text = 'goes in now'
  const send = vi.fn(async (sent: string) => {
    own.rows = [{ id: 'local', accountId: 'owner', deviceId: 'host', sessionId: 'session', text: sent, createdAt: 1, queued: false, steerIfBusy: true }]
    changed()
  })
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <SessionConversation timeline={timeline} deviceId="host" sessionId="session" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={send} agentWorking
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} })
  await page.getByTestId('prompt-editor').fill(text)
  await page.getByRole('button', { name: translateSessionMessage('composer.sendMessage'), exact: true }).click()
  await until('its copy is in the conversation', () => [...harness.container.querySelectorAll('[data-user-card]')].some(card => card.textContent?.includes(text)))
  expect(harness.container.querySelector('[data-queued-prompt-id]')).toBeNull()
})

it.each((['accepted', 'failed'] as const).flatMap(result => (['append', 'replace', 'shared-prefix', 'clear', 'unchanged'] as const).map(edit => ({ result, edit }))))('preserves words typed during durable custody ($result / $edit)', async ({ result, edit }) => {
  await page.viewport(390, 844)
  const timeline = emptyAgentWatchTimeline()
  const own = state()
  own.accountId = 'owner'; own.rows = EMPTY; own.valid = () => true
  const submitted = edit === 'shared-prefix' ? 'Hi' : 'queued original'
  const live = edit === 'append' ? `${submitted} appended words` : edit === 'shared-prefix' ? 'Hi again'
    : edit === 'clear' ? '' : edit === 'unchanged' ? submitted : 'new draft'
  let commit!: () => void
  const durable = new Promise<void>(resolve => { commit = resolve })
  const send = vi.fn(async (text: string) => {
    await durable
    if (result === 'failed') throw Error('storage unavailable')
    own.rows = [{ id: 'local', accountId: 'owner', deviceId: 'host', sessionId: 'session', text, createdAt: 1, queued: false, steerIfBusy: true }]
    changed()
  })
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <SessionConversation timeline={timeline} deviceId="host" sessionId="session" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={send} agentWorking
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} })
  await page.getByTestId('prompt-editor').fill(submitted)
  await page.getByRole('button', { name: translateSessionMessage('composer.sendMessage'), exact: true }).click()
  await until('durable custody has started', () => send.mock.calls.length === 1)
  expect(page.getByTestId('prompt-editor').element().textContent).toBe(submitted)
  // Not fill(): on a contenteditable it selects through the DOM and presses Delete before ProseMirror has read
  // that selection (selectionchange is async). Under load the Delete hit a caret and nothing was replaced.
  // Replace the words the way a person does: select all through the editor's own keymap, then type.
  await page.getByTestId('prompt-editor').click()
  await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}')
  await userEvent.keyboard(live || '{Backspace}')
  await act(async () => { commit(); await send.mock.results[0].value.catch(() => {}) })
  const expected = result === 'accepted' && live === submitted ? '' : live
  const current = page.getByTestId('prompt-editor').element().textContent!
  expect(current).toBe(expected)
  if (result === 'failed') expect(own.rows).toHaveLength(0)
  expect(send).toHaveBeenCalledTimes(1)
})

it('shows and retries an online host refusal outside the normal locked queue', async () => {
  await page.viewport(390, 844)
  const own = state()
  // The window's one outbox: the retry button retries that one id.
  core = installOutboxCore({ accountId: 'owner' })
  const retry = vi.spyOn(core.outbox, 'retry').mockResolvedValue(undefined)
  own.accountId = 'owner'; own.valid = () => true
  const input = { id: 'refused-local', accountId: 'owner', deviceId: 'host', sessionId: 'session', text: 'local refused input', createdAt: 1,
    queued: true, failure: { code: 'send-failed' as const, message: 'Provider login expired' }, admission: 'rejected' as const }
  own.rows = [input]
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <SessionConversation timeline={emptyAgentWatchTimeline()} deviceId="host" sessionId="session" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} footerNotice={<SessionInputQueue sessionId="session" waitingForConnection={false} />} />, { contacts: {} })
  await until('the connected host refusal is visible', () => !!harness.container.querySelector('[data-native-input-id="refused-local"] [data-send-state="failed"]'))
  const status = harness.container.querySelector('[data-native-input-id="refused-local"] [data-send-state="failed"]')!
  expect(status.textContent).toContain('Provider login expired')
  expect(harness.container.querySelector('[data-queued-prompt-id="refused-local"]')).toBeNull()
  expect(own.rows).toEqual([input])
  await page.getByRole('button', { name: translateSessionMessage('transcript.retrySend'), exact: true }).click()
  expect(retry).toHaveBeenCalledExactlyOnceWith(input.id)
})

it('applies viewport geometry through CSS without rerendering the retained page', async () => {
  await page.viewport(390, 844)
  let renders = 0
  function RetainedPage() { renders++; return <div>Existing conversation</div> }
  harness = createReactHarness()
  await renderWithAppProviders(harness, <PhoneViewportShell mobile><RetainedPage /></PhoneViewportShell>, { contacts: {} })
  const shell = harness.container.querySelector('.gg-phone-viewport-shell')!
  await until('shell follows the initial native viewport', () => shell.getBoundingClientRect().height === 844)
  const initialRenders = renders
  await page.viewport(390, 500)
  await until('CSS receives the smaller native viewport', () => shell.getBoundingClientRect().height === 500)
  expect(renders).toBe(initialRenders)
  // @@@shell-geometry-not-inherited: the page under the shell never sees the geometry, so a keyboard resize leaves its styles alone.
  expect(getComputedStyle(shell).getPropertyValue('--phone-viewport-height')).toBe('500px')
  expect(getComputedStyle(harness.container.querySelector('.gg-phone-viewport-shell > div')!).getPropertyValue('--phone-viewport-height')).toBe('')
  await page.viewport(390, 844)
  await until('CSS restores the full viewport', () => shell.getBoundingClientRect().height === 844)
  expect(renders).toBe(initialRenders)
})


it.each((['accepted', 'failed'] as const).flatMap(result => (['unchanged', 'shared-prefix', 'append', 'clear', 'closed'] as const).map(edit => ({ result, edit }))))('settles the shared draft across composer mounts ($result / $edit)', async ({ result, edit }) => {
  await page.viewport(390, 844)
  const own = state()
  own.accountId = 'owner'; own.rows = EMPTY; own.valid = () => true
  const drafts: Record<string, string> = {}
  const capture = phoneDraftTrace.begin(`${result}/${edit}`, () => drafts['session:host/session'] ?? '')
  onTestFailed(() => phoneDraftTrace.report(capture))
  const setDraft = (key: string, update: string | ((text: string) => string)) => {
    phoneDraftTrace.note('store.write.before', { key, previous: drafts[key], update: typeof update === 'string' ? update : 'functional' }, true)
    drafts[key] = typeof update === 'function' ? update(drafts[key] ?? '') : update
    phoneDraftTrace.note('store.write.after', { key, text: drafts[key] })
  }
  let commit!: () => void
  const durable = new Promise<void>(resolve => { commit = resolve })
  const send = vi.fn(async (text: string) => {
    await durable
    if (result === 'failed') throw Error('storage unavailable')
    own.rows = [{ id: 'remount', accountId: 'owner', deviceId: 'host', sessionId: 'session', text, createdAt: 1, queued: false, steerIfBusy: true }]
    changed()
  })
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  const render = (epoch: number | null) => {
    const store = chatStore({ drafts, setDraft, keepDraft: (key, text) => { drafts[key] = text } })
    phoneDraftTrace.note('fixture.render', { epoch, setDraft: phoneDraftTrace.id(store.setDraft), mentions: phoneDraftTrace.id(store.setDraftMentions), attachments: phoneDraftTrace.id(store.setDraftAttachments) })
    return renderWithAppProviders(harness, epoch === null ? null : <SessionConversation key={epoch} timeline={emptyAgentWatchTimeline()} deviceId="host" sessionId="session" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={send} agentWorking
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {}, chat: store })
  }
  await render(1)
  await page.getByTestId('prompt-editor').fill('Hi')
  await page.getByRole('button', { name: translateSessionMessage('composer.sendMessage'), exact: true }).click()
  await until('the original composer awaits durable custody', () => send.mock.calls.length === 1)
  await render(null)
  expect(drafts['session:host/session']).toBe('Hi')
  const live = edit === 'shared-prefix' ? 'Hi again' : edit === 'append' ? 'Hi appended' : edit === 'clear' ? '' : 'Hi'
  if (edit !== 'closed') {
    await render(2)
    expect(page.getByTestId('prompt-editor').element().textContent).toBe('Hi')
    phoneDraftTrace.observeEditor(page.getByTestId('prompt-editor').element())
    if (edit === 'clear') {
      // fill('') uses separate DOM selection/delete commands; use the real editor keymap.
      // The same AllSelection path is exercised in input-area-hidden-empty.test.tsx.
      await page.getByTestId('prompt-editor').click()
      const modifier = /Mac/.test(navigator.platform) ? 'Meta' : 'Control'
      await userEvent.keyboard(`{${modifier}>}a{/${modifier}}{Backspace}`)
    } else await page.getByTestId('prompt-editor').fill(live)
    await until('the edit reaches both the real document and DOM before settling the send', () => {
      const editor = page.getByTestId('prompt-editor').element()
      return readComposer(editor) === live && editor.textContent === live
    })
  }
  phoneDraftTrace.note('commit.release')
  await act(async () => { commit(); await send.mock.results[0].value.catch(() => {}) })
  phoneDraftTrace.note('commit.settled')
  await render(2)
  if (result === 'accepted') await until('the committed input is visible after reopening', () => [...harness.container.querySelectorAll('[data-user-card]')].some(card => card.textContent?.includes('Hi')))
  else expect(own.rows).toHaveLength(0)
  expect(page.getByTestId('prompt-editor').element().textContent).toBe(result === 'accepted' && live === 'Hi' ? '' : live)
  expect(send).toHaveBeenCalledTimes(1)
})


it.each((['phone', 'native'] as const).flatMap(mode => ['', 'Hi again', 'Hi appended'].map(text => ({ mode, text }))))('keeps input that advances before draft hydration ($mode / $text)', async ({ mode, text }) => {
  await page.viewport(mode === 'phone' ? 390 : 1000, 844)
  viewStateCache.write('view:owner/task:host/hydrate/draft', undefined)
  let pulse!: () => void
  function AfterInput({ active }: { active: boolean }) {
    useLayoutEffect(() => {
      if (active) {
        const editor = document.querySelector('[data-testid="prompt-editor"]')!
        writeComposer(editor, text)
        expect(readComposer(editor)).toBe(text)
        expect(editor.textContent).toBe(text)
      }
    }, [active])
    return null
  }
  function Fixture() {
    const [active, setActive] = useState(false)
    pulse = () => setActive(true)
    return <><SessionConversation timeline={emptyAgentWatchTimeline()} deviceId="host" sessionId="hydrate" agentName="Agent" nativeRecord
      sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking
      onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} /><AfterInput active={active} /></>
  }
  Object.assign(state(), { accountId: 'owner', rows: EMPTY, valid: () => true })
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <Fixture />, { contacts: {} })
  await page.getByTestId('prompt-editor').fill('different')
  await act(async () => { writeComposer(page.getByTestId('prompt-editor').element(), 'Hi'); pulse() })
  expect(page.getByTestId('prompt-editor').element().textContent).toBe(text)
})


// Compare fixture callback churn with real production stores after a model-level keyboard clear.
it.each(['fixture', 'production'] as const)('traces reopened clear with %s persistence callbacks', async mode => {
  await page.viewport(390, 844)
  const own = state()
  own.accountId = 'owner'; own.rows = EMPTY; own.valid = () => true
  const draftKey = 'session:host/session'
  const fixtureDrafts: Record<string, string> = {}
  let currentDrafts = fixtureDrafts
  const capture = phoneDraftTrace.begin(`callback-control/${mode}`, () => currentDrafts[draftKey] ?? '')
  onTestFailed(() => phoneDraftTrace.report(capture))
  const setDraft = (key: string, update: string | ((text: string) => string)) => {
    phoneDraftTrace.note('store.write.before', { key, value: typeof update === 'string' ? update : 'functional' }, true)
    fixtureDrafts[key] = typeof update === 'function' ? update(fixtureDrafts[key] ?? '') : update
    phoneDraftTrace.note('store.write.after', fixtureDrafts[key])
  }
  let commit!: () => void
  const durable = new Promise<void>(resolve => { commit = resolve })
  const send = vi.fn(async () => { await durable; throw Error('storage unavailable') })
  const conversation = (epoch: number | null) => epoch === null ? null : <SessionConversation key={epoch}
    timeline={emptyAgentWatchTimeline()} deviceId="host" sessionId="session" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={send} agentWorking
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />
  function ProductionStore({ epoch }: { epoch: number | null }) {
    const words = useDraftStore()
    const attachments = useDraftAttachmentsStore()
    currentDrafts = words.drafts
    const tracedSetDraft = useCallback((key: string, update: Parameters<typeof words.setDraft>[1]) => {
      phoneDraftTrace.note('production.store.write', { key, value: typeof update === 'string' ? update : 'functional' }, true)
      words.setDraft(key, update)
    }, [words.setDraft])
    phoneDraftTrace.note('production.render', { setter: phoneDraftTrace.id(tracedSetDraft), mentions: phoneDraftTrace.id(words.setDraftMentions), attachments: phoneDraftTrace.id(attachments.setDraftAttachments) })
    return <ChatStoreProvider value={chatStore({ ...words, ...attachments, setDraft: tracedSetDraft })}>{conversation(epoch)}</ChatStoreProvider>
  }
  harness = createReactHarness()
  harness.container.style.cssText = 'height:800px;width:390px;display:flex;flex-direction:column'
  const render = (epoch: number | null) => {
    const store = chatStore({ drafts: fixtureDrafts, setDraft, keepDraft: (key, text) => { fixtureDrafts[key] = text } })
    phoneDraftTrace.note('fixture.render', { epoch, mentions: phoneDraftTrace.id(store.setDraftMentions), attachments: phoneDraftTrace.id(store.setDraftAttachments) })
    return renderWithAppProviders(harness, mode === 'production' ? <ProductionStore epoch={epoch} /> : conversation(epoch), { contacts: {}, chat: store })
  }
  await render(1)
  await page.getByTestId('prompt-editor').fill('Hi')
  await page.getByRole('button', { name: translateSessionMessage('composer.sendMessage'), exact: true }).click()
  await until('pending send', () => send.mock.calls.length === 1)
  await render(null)
  await render(2)
  phoneDraftTrace.observeEditor(page.getByTestId('prompt-editor').element())
  // Playwright fill('') selects the DOM and sends Delete in separate protocol commands.
  // The captured failure handles Delete at a collapsed model caret before selectionchange arrives.
  await page.getByTestId('prompt-editor').click()
  const modifier = /Mac/.test(navigator.platform) ? 'Meta' : 'Control'
  await userEvent.keyboard(`{${modifier}>}a{/${modifier}}{Backspace}`)
  await until('the clear has reached the document and DOM before failure', () => {
    const node = page.getByTestId('prompt-editor').element()
    return readComposer(node) === '' && node.textContent === ''
  })
  phoneDraftTrace.note('clear.model-established')
  expect(capture.entries.some(entry => entry.event === 'onChange.enter' && (entry.detail as { value: unknown }).value === '')).toBe(true)
  await act(async () => { commit(); await send.mock.results[0].value.catch(() => {}) })
  await render(2)
  phoneDraftTrace.note('failure.rendered')
  expect(readComposer(page.getByTestId('prompt-editor').element())).toBe('')
  expect(page.getByTestId('prompt-editor').element().textContent).toBe('')
})
