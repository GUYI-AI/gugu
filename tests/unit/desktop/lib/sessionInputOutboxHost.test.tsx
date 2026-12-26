// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import { OutboxHost as SessionInputOutboxHost } from '../../../../apps/desktop/src/hooks/useOutboxHost'
import { enqueueSessionInput, retrySessionInputs, state } from '../../../../apps/desktop/src/lib/outbox/kinds/sessionInput'
import { installOutboxCore, memoryOutboxStorage, settle } from '../../../helpers/sessionInputOutbox'
import { SessionInputQueue } from '../../../../apps/desktop/src/components/chat/SessionInputQueue'
import { updateDeviceSessions } from '../../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory'
import { messageQuoteText, readMessageQuote } from '@gugu/core/shared/ui/messageQuote'
import { SessionInputAdmissionError, sessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission'
import { REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth'
import { DeviceRpcChannelError } from '@gugu/core/cloud/deviceRpcRequester'

import previousSend from '../../../fixtures/session-input-with-files.json'

const toast = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/session/renderer/lib/hooks/use-toast', () => ({ toast }))
const notices = vi.hoisted(() => ({ show: vi.fn(), dismiss: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/notices', () => ({ notify: notices.show, dismissNotice: notices.dismiss }))
const scope = vi.hoisted(() => ({ owner: 'account-a', platform: 'electron', phones: [] as Array<{ device_id: string; is_online: boolean; last_seen_at?: string; capabilities: { host_kind: string; remote_protocol?: number } }>, devices: [{ device_id: 'host-a', is_online: false, capabilities: {} }], received: new Map<string, string>(), send: vi.fn(), machines: [] as (string | null)[] }))
vi.mock('../../../../apps/desktop/src/lib/sessionPublication', () => ({ getRendererSession: () => ({ user: { id: scope.owner } }), observeRendererSession: () => () => {} }))
vi.mock('../../../../apps/desktop/src/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: scope.devices, phones: scope.phones }) }))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: { get kind() { return scope.platform } } }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', async original => ({ ...await original<object>(), rpcOn: (machine: string | null) => ({ sessionTimeline: { sessionSend: (request: unknown) => { scope.machines.push(machine); return scope.send(request) } } }) }))
vi.mock('../../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({ sendSessionInput: async (_device: string, request: { clientMessageId: string }) => {
  const reply = await scope.send(request)
  if (!reply.ok) throw new SessionInputAdmissionError(reply.error.message, sessionInputAdmission(reply.error), reply.error.code)
  return reply.value
} }))
vi.mock('../../../../apps/desktop/src/mobile/local-agent/phoneHostRpc', () => ({ invokePhoneHost: async (_device: string, _channel: string, [request]: [{ conversationId: string; text: string; clientRequestId: string }]) => {
  await scope.send(request)
  return { accepted: true }
} }))
// This computer's own session list sync is another subject; these cases read only what the outbox sends.
vi.mock('../../../../apps/desktop/src/hooks/useLocalSessionDirectory', () => ({ useLocalSessionDirectory: () => undefined }))
// The host also registers the App-notice kind; its cloud client is another subject.
vi.mock('../../../../apps/desktop/src/session/renderer/localization/locale-store', async original => ({ ...await original<object>(), translateSessionMessage: (key: string) => key === 'composer.attachmentHostUpdateRequired' ? 'Update the task host to send attachments' : key === 'composer.annotationHostUpdateRequired' ? 'Update the task host to send comments' : 'Waiting for host; sends automatically' }))
let harness: ReturnType<typeof createReactHarness>
let core: ReturnType<typeof installOutboxCore> | undefined
/** The window's one outbox for the case's account (the app's comes from the replica); OutboxHost registers the kinds. */
const signIn = (owner: string) => { core?.dispose(); scope.owner = owner; core = installOutboxCore({ accountId: owner }) }
const rows = () => state().rows
/** What used to be a flush: a host or the network came back, everything waiting goes now. */
const kick = async () => { await retrySessionInputs(); await settle() }
beforeEach(() => { toast.mockClear(); notices.show.mockClear(); notices.dismiss.mockClear(); harness = createReactHarness(); signIn('account-a') })
afterEach(() => { harness.cleanup(); core?.dispose(); core = undefined; scope.owner = 'account-a'; scope.platform = 'electron'; scope.phones = []; scope.devices = [{ device_id: 'host-a', is_online: false, capabilities: {} }]; scope.received.clear(); scope.send.mockReset(); scope.machines = [] })

describe('native input shell lifecycle', () => {
  it('replays a persisted attachment request with the exact body the host already admitted', async () => {
    // Captured from the previous task host after accepting the input and before its ACK reached the sender.
    const { input, ownerId } = previousSend
    const storage = memoryOutboxStorage()
    await storage.write(ownerId, [{
      accountId: ownerId, id: input.clientRequestId, kind: 'sessionInput', lane: 'session:local/' + input.conversationId,
      order: 1, dependsOn: [], state: 'sending', rev: 1, attempts: 1,
      payload: { deviceId: null, sessionId: input.conversationId, text: input.text, files: input.files, createdAt: 1 },
    }], [])
    core?.dispose()
    scope.owner = ownerId
    core = installOutboxCore({ accountId: ownerId, storage })
    const { clientRequestId: clientMessageId, ...original } = input
    scope.send.mockResolvedValue({ ok: true, value: { clientMessageId } })
    await harness.render(<SessionInputOutboxHost accountId={ownerId} />)
    await vi.waitFor(() => expect(scope.send).toHaveBeenCalledExactlyOnceWith({ ...original, clientMessageId }))
    await vi.waitFor(() => expect(storage.rows.size).toBe(0))
  })

  it('sends a write a previous build held in its own queue at load, with the exact body, for its host to hold', async () => {
    const { input, ownerId } = previousSend
    const { clientRequestId: clientMessageId, ...original } = input
    const storage = memoryOutboxStorage()
    const payload = { deviceId: null, sessionId: original.conversationId, text: original.text, files: original.files, createdAt: 1, queued: true, sendQueue: { order: 1 } }
    await storage.write(ownerId, [{ accountId: ownerId, id: clientMessageId, kind: 'sessionInput', lane: 'session:local/' + original.conversationId,
      order: 1, dependsOn: [], state: 'held' as never, rev: 1, attempts: 0, payload }], [])
    core?.dispose()
    scope.owner = ownerId
    core = installOutboxCore({ accountId: ownerId, storage })
    scope.send.mockResolvedValue({ ok: true, value: { clientMessageId } })
    await harness.render(<SessionInputOutboxHost accountId={ownerId} />)
    await vi.waitFor(() => expect(scope.send).toHaveBeenCalledExactlyOnceWith({ ...original, clientMessageId }))
    await vi.waitFor(() => expect(storage.rows.size).toBe(0))
  })

  it('recovers one failed input once for its own reconnect, not every host snapshot', async () => {
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: {} }]
    const sessions = [{ conversationId: 'edge', nativeInputVersion: 2 } as never]
    updateDeviceSessions('host-a', { cached: false, connected: true, sessions })
    scope.send.mockResolvedValue({ ok: false, error: { code: 'send_failed', message: 'offline', admission: 'uncertain' } })
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    const input = await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'edge', text: 'again', queued: false })
    await vi.waitFor(() => expect(core!.outbox.get(input.id)?.state).toBe('waiting'))
    for (let count = 0; count < 3; count++) await act(kick)
    expect(core!.outbox.get(input.id)?.state).toBe('failed')
    await act(async () => {
      updateDeviceSessions('elsewhere', { connected: true })
      await settle()
      updateDeviceSessions('host-a', { loading: true })
      await settle()
      scope.devices = [...scope.devices]
      await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
      await settle()
    })
    expect(scope.send).toHaveBeenCalledTimes(4)
    await act(async () => {
      updateDeviceSessions('host-a', { connected: false })
      await settle()
      updateDeviceSessions('host-a', { connected: true })
      await settle()
      updateDeviceSessions('host-a', { loading: false })
      await settle()
    })
    expect(scope.send).toHaveBeenCalledTimes(5)
  })

  it('shows a native device failure once and retries the same saved input from the notice', async () => {
    const message = 'Native personal-message device is unavailable'
    scope.send.mockResolvedValue({ ok: false, error: { code: 'send_failed', message, admission: 'uncertain' } })
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    const input = await enqueueSessionInput({ deviceId: null, sessionId: 'personal-task', text: 'keep this input', queued: false })
    await vi.waitFor(() => expect(core!.outbox.get(input.id)?.state).toBe('waiting'))
    for (let count = 0; count < 3; count += 1) await act(kick)
    expect(notices.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      description: message, tier: 'error', action: expect.objectContaining({ onClick: expect.any(Function) }),
    }))
    await act(kick)
    expect(notices.show).toHaveBeenCalledTimes(1)
    scope.send.mockResolvedValue({ ok: true, value: { clientMessageId: input.id } })
    const notice = notices.show.mock.calls[0]![0]
    await act(async () => { notice.action.onClick(); await settle() })
    expect(core!.outbox.get(input.id)).toBeUndefined()
    expect(scope.send.mock.lastCall?.[0]).toMatchObject({ clientMessageId: input.id, text: 'keep this input' })
    expect(notices.dismiss).toHaveBeenCalledWith(notice.key)
  })

  it.each(['electron', 'web'])('keeps a previous host without an admission decision in automatic recovery (%s)', async platform => {
    scope.platform = platform
    signIn(`legacy-refusal-${platform}`)
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: { remote_protocol: REMOTE_PROTOCOL_VERSION - 1 } }]
    updateDeviceSessions('host-a', { cached: false, sessions: [{ conversationId: 'legacy-task', nativeInputVersion: 2 } as never] })
    scope.send.mockResolvedValue({ ok: false, error: { code: 'session_not_found', message: 'same negative reply, no admission conclusion' } })
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    let id: string | undefined
    await act(async () => {
      id = (await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'legacy-task', text: 'keep recovering', queued: false })).id
      await vi.waitFor(async () => expect(rows()[0]?.failure).toBeDefined())
    })
    await act(async () => { await kick() })
    expect(scope.send).toHaveBeenCalledTimes(2)
    expect(scope.send.mock.calls.map(([request]) => request.clientMessageId)).toEqual([id, id])
    // No admission decision: it stays in automatic recovery (waiting, then undelivered), never refused.
    expect(rows()).toMatchObject([{ id, text: 'keep recovering', failure: { code: 'send-failed' } }])
    expect(rows()[0]!.admission).toBeUndefined()
  })

  it.each([null, 'host-a'])('does not automatically resend a definitive host refusal (%s)', async deviceId => {
    signIn(`rejected-input-${deviceId ?? 'local'}`)
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: {} }]
    updateDeviceSessions('host-a', { cached: false, sessions: [{ conversationId: 'deleted-task', nativeInputVersion: 2 } as never] })
    // The admission boundary now explicitly refuses the send; a legacy negative reply has no such decision.
    scope.send.mockResolvedValue({ ok: false, error: { code: 'session_not_found', message: '这台机器上没有会话 deleted-task', admission: 'rejected' } })
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    let inputId: string | undefined
    await act(async () => {
      const input = await enqueueSessionInput({ deviceId, sessionId: 'deleted-task', text: 'keep this text for me', queued: false })
      inputId = input.id
      await vi.waitFor(async () => expect(rows()[0]?.failure).toBeDefined())
    })
    expect(scope.send).toHaveBeenCalledTimes(1)
    await act(async () => { await kick() })
    expect(scope.send).toHaveBeenCalledTimes(1)
    expect(rows()).toMatchObject([{ id: inputId, text: 'keep this text for me' }])
  })

  it('names attached files in the sender queue instead of printing their link syntax', async () => {
    Object.assign(state(), { accountId: scope.owner, valid: () => true, rows: [{ id: 'upload', accountId: scope.owner,
      sessionId: 'task', text: 'caption\n\n[brief.txt](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)',
      queued: true, failure: { code: 'send-failed', message: 'upload interrupted' } }] })
    await harness.render(<SessionInputQueue sessionId="task" waitingForConnection />)
    expect(harness.container.textContent).toContain('caption')
    expect(harness.container.textContent).toContain('brief.txt')
    expect(harness.container.textContent).not.toContain('gugu-file://')
  })

  it('shows a second failed upload outside the occupied transcript slot without repeating the first', async () => {
    const input = { accountId: scope.owner, sessionId: 'task', queued: false, undelivered: true,
      failure: { code: 'send-failed', message: 'upload interrupted', beforeHost: true } }
    Object.assign(state(), { accountId: scope.owner, valid: () => true, rows: [
      { ...input, id: 'one', text: 'first' }, { ...input, id: 'two', text: 'next' },
    ] })
    await harness.render(<SessionInputQueue sessionId="task" waitingForConnection inTranscript={['one']} />)
    expect(harness.container.querySelector('[data-native-input-id="one"]')).toBeNull()
    expect(harness.container.querySelector('[data-native-input-id="two"] [data-send-state="failed"]')).not.toBeNull()
  })

  it('draws an input its host never answered as not sent with its resend, and its files by name, never their links', async () => {
    Object.assign(state(), { accountId: scope.owner, valid: () => true, rows: [{ id: 'unanswered', accountId: scope.owner, deviceId: 'host-a', sessionId: 'red-task',
      text: 'still mine\n\n[brief.txt](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)', createdAt: 1, undelivered: true, failure: { code: 'host-offline' } }] })
    await harness.render(<SessionInputQueue sessionId="red-task" waitingForConnection />)
    const row = harness.container.querySelector('[data-native-input-id="unanswered"]')!
    expect(row.querySelector('[data-send-state="sending"]')).toBeNull()
    expect(row.querySelector('[role="alert"] button')).not.toBeNull()
    expect(row.textContent).toContain('still mine · brief.txt')
    expect(row.textContent).not.toContain('gugu-file')
  })

  it('offers no resend for an input whose files are gone: they must be chosen again', async () => {
    Object.assign(state(), { accountId: scope.owner, valid: () => true, rows: [{ id: 'gone', accountId: scope.owner, deviceId: 'host-a', sessionId: 'red-task', queued: true,
      text: 'big one', createdAt: 1, admission: 'rejected', failure: { code: 'send-failed', message: 'choose it again', needsFile: true } }] })
    await harness.render(<SessionInputQueue sessionId="red-task" waitingForConnection />)
    const alert = harness.container.querySelector('[data-native-input-id="gone"] [role="alert"]')!
    expect(alert.textContent).toContain('choose it again')
    expect(alert.querySelector('button')).toBeNull()
  })
  it.each(['electron', 'web'])('sends to a desktop with explicit input v2 despite missing or stale heartbeat protocol (%s)', async platform => {
    scope.platform = platform
    signIn(`desktop-files-${platform}`)
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: {} }]
    scope.send.mockImplementation(async (request: { clientMessageId: string }) => ({ ok: true, value: { accepted: 'started', clientMessageId: request.clientMessageId } }))
    updateDeviceSessions('host-a', { cached: false, sessions: [{ conversationId: 'desktop-files', nativeInputVersion: 2 } as never] })
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    const caption = 'caption\n\n[brief.txt](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)'
    await act(async () => {
      await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'desktop-files', text: caption, queued: false })
      await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'desktop-files', text: 'following text', queued: false })
      await kick()
    })
    expect(scope.send.mock.calls.map(([request]) => request.text)).toEqual([caption, 'following text'])
    expect(rows()).toEqual([])
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: { remote_protocol: REMOTE_PROTOCOL_VERSION - 1 } }]
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    await act(async () => { await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'desktop-files', text: 'after host upgrade', queued: false }); await kick() })
    expect(scope.send.mock.calls[2][0].text).toBe('after host upgrade')
  })

  it('waits for the desktop input advertisement, then drains the input and later text when v2 arrives', async () => {
    signIn('desktop-input-advertisement')
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: {} }]
    scope.send.mockImplementation(async (request: { clientMessageId: string }) => ({ ok: true, value: { accepted: 'started', clientMessageId: request.clientMessageId } }))
    updateDeviceSessions('host-a', { cached: false, sessions: [] })
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    const caption = 'caption\n\n[brief.txt](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)'
    await act(async () => {
      await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'unknown-input', text: caption, queued: false })
      await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'unknown-input', text: 'following text', queued: false })
      await kick()
    })
    expect(scope.send).not.toHaveBeenCalled()
    updateDeviceSessions('host-a', { cached: false, sessions: [{ conversationId: 'unknown-input', nativeInputVersion: 2 } as never] })
    await act(async () => { await kick() })
    expect(scope.send.mock.calls.map(([request]) => request.text)).toEqual([caption, 'following text'])
    expect(rows()).toEqual([])
  })

  it('hands a queued input to the reconnecting host, preserving its words and draining later text', async () => {
    signIn('expired-attachment-owner')
    scope.devices = [{ device_id: 'host-a', is_online: false, capabilities: {} }]
    scope.send.mockImplementation(async (request: { clientMessageId: string; text: string }) => ({ ok: true, value: { accepted: 'started', clientMessageId: request.clientMessageId } }))
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    await act(async () => {
      await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'expired-task', text: 'caption\n\n[brief.txt](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)', queued: false })
      await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'expired-task', text: 'following text', queued: false })
    })
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: { remote_protocol: REMOTE_PROTOCOL_VERSION } }]
    updateDeviceSessions('host-a', { cached: false, sessions: [{ conversationId: 'expired-task', nativeInputVersion: 2 } as never] })
    await act(async () => { await harness.render(<SessionInputOutboxHost accountId={scope.owner} />); await kick() })
    expect(scope.send.mock.calls.map(([request]) => request.text)).toEqual(['caption\n\n[brief.txt](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)', 'following text'])
    expect(rows()).toEqual([])
    expect(toast).not.toHaveBeenCalled()
  })

  it('retains the input and the typed host refusal while custody has not been acknowledged', async () => {
    signIn('attachment-failure-owner')
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: { remote_protocol: REMOTE_PROTOCOL_VERSION } }]
    updateDeviceSessions('host-a', { cached: false, sessions: [{ conversationId: 'attachment-failure', nativeInputVersion: 2 } as never] })
    scope.send.mockResolvedValue({ ok: false, error: { message: '2 件附件没取到，请重试' } })
    await harness.render(<><SessionInputOutboxHost accountId={scope.owner} /><SessionInputQueue sessionId="attachment-failure" waitingForConnection={false} /></>)
    await act(async () => { await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'attachment-failure', text: 'read the files', queued: false }) })
    await vi.waitFor(async () => expect(rows()[0]).toMatchObject({ failure: { code: 'send-failed', message: '2 件附件没取到，请重试' } }))
    expect(scope.send).toHaveBeenCalledWith(expect.objectContaining({ text: 'read the files' }))
    expect(rows()[0]?.text).toBe('read the files')
  })
  // A session on this computer may be named by this computer's own device id (the assistant task pane does): its own
  // host answers over IPC, even while the cloud presence row says offline and without a remote input advertisement.
  it.each(['electron', 'web'])('sends comments only to a host that takes them, refusing the rest before queueing (%s)', async platform => {
    scope.platform = platform
    signIn(`annotations-${platform}`)
    const annotations = [{ number: 1, target: 'docs/index.html', comment: 'Make it red', promptText: '# All comments\n\nComment:\nMake it red' }]
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: { remote_protocol: REMOTE_PROTOCOL_VERSION } }]
    scope.send.mockImplementation(async (request: { clientMessageId: string }) => ({ ok: true, value: { accepted: 'started', clientMessageId: request.clientMessageId } }))
    updateDeviceSessions('host-a', { cached: false, sessions: [{ conversationId: 'annotated', nativeInputVersion: 2 } as never] })
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    await act(async () => { await expect(enqueueSessionInput({ deviceId: 'host-a', sessionId: 'annotated', text: 'apply', annotations, queued: false })).rejects.toThrow('Update the task host to send comments') })
    expect(rows()).toEqual([])
    expect(scope.send).not.toHaveBeenCalled()
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: { remote_protocol: REMOTE_PROTOCOL_VERSION, task_annotations: 1 } as never }]
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    await act(async () => { await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'annotated', text: 'apply', annotations, queued: false }); await kick() })
    expect(scope.send).toHaveBeenCalledTimes(1)
    expect(scope.send.mock.calls[0][0]).toMatchObject({ text: 'apply', annotations })
  })

  it('tells the person to update a phone host that does not take comments (iOS), instead of dropping them', async () => {
    signIn('annotations-ios')
    scope.phones = [{ device_id: 'phone-ios', is_online: true, capabilities: { host_kind: 'phone', remote_protocol: 18 } }]
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    const annotations = [{ number: 1, target: 'docs/index.html', comment: 'Make it red', promptText: 'Comment:\nMake it red' }]
    await act(async () => { await expect(enqueueSessionInput({ deviceId: 'phone-ios', sessionId: 'ios-task', text: 'apply', annotations, queued: false })).rejects.toThrow('Update the task host to send comments') })
    expect(rows()).toEqual([])
    expect(scope.send).not.toHaveBeenCalled()
    scope.phones = []
  })

  it('sends to this computer over IPC when the input names its own device id', async () => {
    signIn('account-own-id')
    scope.devices = [{ device_id: 'this-computer', is_online: false, is_current_device: true, capabilities: {} } as never]
    scope.send.mockImplementation(async (request: { clientMessageId: string }) => ({ ok: true, value: { accepted: 'started', clientMessageId: request.clientMessageId } }))
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    await act(async () => { await enqueueSessionInput({ deviceId: 'this-computer', sessionId: 'session-own', text: 'Only reply OK', queued: false }) })
    await vi.waitFor(() => expect(scope.send).toHaveBeenCalledTimes(1))
    expect(scope.machines).toEqual([null])
  })
  it('does not display another message box while online inputs wait for native acknowledgement', async () => {
    signIn('account-online')
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: {} }]
    let acknowledge!: (value: { ok: true; value: { accepted: string; clientMessageId: string } }) => void
    let currentId = ''
    scope.send.mockImplementation((request: { clientMessageId: string }) => {
      currentId = request.clientMessageId
      return new Promise(resolve => { acknowledge = resolve })
    })
    updateDeviceSessions('host-a', { cached: false, sessions: [{ conversationId: 'session-a', nativeInputVersion: 1 } as never] })
    await harness.render(<><SessionInputOutboxHost accountId={scope.owner} /><SessionInputQueue sessionId="session-a" waitingForConnection={false} /></>)
    await act(async () => {
      await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'session-a', text: 'First inserted input', queued: false })
      await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'session-a', text: 'Second inserted input', queued: false })
    })
    await vi.waitFor(() => expect(scope.send).toHaveBeenCalledTimes(1))
    expect(harness.container.querySelector('[data-native-input-queue]')).toBeNull()
    expect(harness.container.textContent).not.toContain('Waiting for host')
    await act(async () => { acknowledge({ ok: true, value: { accepted: 'queued', clientMessageId: currentId } }) })
    await vi.waitFor(() => expect(scope.send).toHaveBeenCalledTimes(2))
    await act(async () => { acknowledge({ ok: true, value: { accepted: 'queued', clientMessageId: currentId } }) })
  })

  it('keeps the complete quote for one native delivery, sent once the host is back; the queue band never draws a sent input', async () => {
    signIn('account-quoted')
    const source = { kind: 'session' as const, sessionId: '135e6cc4-30a6-4ba3-9ffb-46719ba71dc0', itemId: 'turn:s34:message:4c3f357d-efcc-4000-8000-000000000001' }
    const body = '手机排队原话\n@[tri29-file.txt](/Users/test/Documents/tri29-file.txt)'
    const text = messageQuoteText(source, '源消息原文', 'Claude 3') + body
    scope.send.mockImplementation(async (request: { clientMessageId: string; text: string }) => {
      scope.received.set(request.clientMessageId, request.text)
      return { ok: true, value: { accepted: 'started', clientMessageId: request.clientMessageId } }
    })
    updateDeviceSessions('host-a', { cached: false, sessions: [{ conversationId: 'session-a', nativeInputVersion: 1 } as never] })
    await harness.render(<><SessionInputOutboxHost accountId={scope.owner} /><SessionInputQueue sessionId="session-a" waitingForConnection /></>)
    let input!: Awaited<ReturnType<typeof enqueueSessionInput>>
    await act(async () => { input = await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'session-a', text, queued: false }) })
    // The host is offline: the input waits for it, unsent; the conversation draws its copy (one owner), the band nothing.
    await vi.waitFor(() => expect(state().rows.find(row => row.id === input.id)?.failure).toBeDefined())
    expect(harness.container.querySelector('[data-native-input-id]')).toBeNull()
    expect(scope.send).not.toHaveBeenCalled()
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: {} }]
    await harness.render(<><SessionInputOutboxHost accountId={scope.owner} /><SessionInputQueue sessionId="session-a" waitingForConnection={false} /></>)
    await vi.waitFor(() => expect(scope.received.size).toBe(1))
    expect(scope.send).toHaveBeenCalledTimes(1)
    expect(scope.send).toHaveBeenCalledWith({ conversationId: 'session-a', text, clientMessageId: input.id })
    expect(readMessageQuote(scope.received.get(input.id)!)).toEqual(expect.objectContaining({ source, excerpt: '源消息原文', body }))
    await vi.waitFor(() => expect(harness.container.querySelector('[data-native-input-id]')).toBeNull())
  })

  it('waits for a phone that was put aside, and sends the same input once when the phone is heard from again', async () => {
    const phone = (seen: string) => [{ device_id: 'phone-ios', is_online: true, last_seen_at: seen, capabilities: { host_kind: 'phone', remote_protocol: 18 } }]
    scope.phones = phone('2026-01-01T00:00:00Z')
    scope.send.mockRejectedValue(new DeviceRpcChannelError('no answer to taskhost.attach', 'unreachable'))
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    let input!: Awaited<ReturnType<typeof enqueueSessionInput>>
    await act(async () => { input = await enqueueSessionInput({ deviceId: 'phone-ios', sessionId: 'ios-task', text: 'while away', queued: false }) })
    await vi.waitFor(() => expect(rows()[0]?.failure).toEqual({ code: 'host-offline' }))
    for (let count = 0; count < 3; count++) await act(kick)
    const tried = scope.send.mock.calls.length
    const show = async (seen: string) => { scope.phones = phone(seen); await act(async () => { await harness.render(<SessionInputOutboxHost accountId={scope.owner} />); await settle() }) }
    await show('2026-01-01T00:00:00Z')
    expect(scope.send).toHaveBeenCalledTimes(tried)
    scope.send.mockResolvedValue(undefined)
    await show('2026-01-01T00:01:00Z')
    await vi.waitFor(() => expect(core!.outbox.get(input.id)).toBeUndefined())
    expect(scope.send).toHaveBeenCalledTimes(tried + 1)
    expect(new Set(scope.send.mock.calls.map(([request]) => request.clientRequestId))).toEqual(new Set([input.id]))
  })

  it('does not send again at every heartbeat of a computer whose line does not answer', async () => {
    const computer = (seen: string) => [{ device_id: 'computer', is_online: true, last_seen_at: seen, capabilities: { host_kind: 'server', remote_protocol: 18 } }]
    scope.phones = computer('2026-01-01T00:00:00Z')
    updateDeviceSessions('computer', { cached: false, connected: true, sessions: [{ conversationId: 'task', nativeInputVersion: 2 }] as never })
    scope.send.mockRejectedValue(new DeviceRpcChannelError('no answer to taskhost.attach', 'unreachable'))
    await harness.render(<SessionInputOutboxHost accountId={scope.owner} />)
    await act(async () => { await enqueueSessionInput({ deviceId: 'computer', sessionId: 'task', text: 'no line', queued: false }) })
    await vi.waitFor(() => expect(rows()[0]?.failure).toEqual({ code: 'host-offline' }))
    for (let count = 0; count < 3; count++) await act(kick)
    const tried = scope.send.mock.calls.length
    expect(tried).toBeGreaterThan(0)
    for (const minute of ['01', '02']) {
      scope.phones = computer(`2026-01-01T00:${minute}:00Z`)
      await act(async () => { await harness.render(<SessionInputOutboxHost accountId={scope.owner} />); await settle() })
    }
    expect(scope.send).toHaveBeenCalledTimes(tried)
  })

  it('keeps offline text visibly queued, then sends once when the host returns, without opening a chat envelope', async () => {
    scope.send.mockImplementation(async (request: { clientMessageId: string; text: string }) => {
      scope.received.set(request.clientMessageId, request.text)
      return { ok: true, value: { accepted: 'started', clientMessageId: request.clientMessageId } }
    })
    updateDeviceSessions('host-a', { cached: false, sessions: [{ conversationId: 'session-a', nativeInputVersion: 1 } as never] })
    await harness.render(<><SessionInputOutboxHost accountId={scope.owner} /><SessionInputQueue sessionId="session-a" waitingForConnection /></>)
    let input!: Awaited<ReturnType<typeof enqueueSessionInput>>
    await act(async () => { input = await enqueueSessionInput({ deviceId: 'host-a', sessionId: 'session-a', text: 'offline original', queued: true }) })
    await vi.waitFor(() => expect(harness.container.textContent).toContain('offline original'))
    expect(scope.send).not.toHaveBeenCalled()
    scope.devices = [{ device_id: 'host-a', is_online: true, capabilities: {} }]
    await harness.render(<><SessionInputOutboxHost accountId={scope.owner} /><SessionInputQueue sessionId="session-a" waitingForConnection={false} /></>)
    await vi.waitFor(() => expect(scope.received.size, JSON.stringify((window as unknown as Record<string, { rows: unknown }>).__GUGU_NATIVE_INPUT_OUTBOX__?.rows)).toBe(1))
    expect([...scope.received]).toEqual([[input.id, 'offline original']])
    expect(scope.send).toHaveBeenCalledWith({ conversationId: 'session-a', text: 'offline original', clientMessageId: input.id })
    await vi.waitFor(() => expect(harness.container.textContent).not.toContain('offline original'))
  })
})
