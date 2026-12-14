/**
 * Session inputs as the outbox kind `sessionInput` (lib/outbox/kinds/sessionInput.ts), driven through the same API the
 * composer and the transcript use, over a real outbox. Only the host transport and the disk are the test's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { SessionInputAdmissionError } from '@gugu/core/shared/sessionInputAdmission'
import { SessionInputFailureError, hostHeadRow, withSessionInputDeadline, type HostPendingRow, type SessionInput, type SessionInputFailure } from '../../../../apps/desktop/src/lib/sessionInput'
import { senderInputDelivery } from '../../../../apps/desktop/src/lib/pendingSessionInput'
import { inputSendLook } from '@session-chat/state/pending-prompt'
import type { LifeView } from '../../../../apps/desktop/src/session/shared/core/sessions/session-life'
import { changeRejectedSessionInput, enqueueSessionInput, holdTurnFile, retrySessionInput, retrySessionInputs, state } from '../../../../apps/desktop/src/lib/outbox/kinds/sessionInput'
import { forgetSentFiles, sentFileOf, sentFilePreview } from '../../../../apps/desktop/src/lib/files/sentFileCopies'
import { linkedPictureSizes } from '@/components/markdown/pictureBox'
import { knownPictureSize } from '../../../../apps/desktop/src/lib/files/pictureSizes'
import { createAttachmentFileSelection } from '../../../../apps/desktop/src/lib/files/attachmentFileSelection'
import { groupFileLink } from '@gugu/core/shared/ui/guguLink'
import { openOutboxStorage } from '../../../../apps/desktop/src/lib/outbox/storage'
import { importLegacyWrites } from '../../../../apps/desktop/src/lib/outbox/legacy'
import { installSessionInputOutbox, memoryOutboxStorage, settle, type InstalledSessionInputs } from '../../../helpers/sessionInputOutbox'

// Only session inputs are under test; the App-notice kind reaches the cloud client.
// A turn's file goes into the agent's folder through the one placement; here it is the test's.
const place = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/files/attachmentsEndpoint', () => ({ placeFolderFile: place }))

let installed: InstalledSessionInputs | undefined
const install = (...args: Parameters<typeof installSessionInputOutbox>) => (installed = installSessionInputOutbox(...args))
afterEach(() => { installed?.dispose(); installed = undefined; vi.useRealTimers() })
const rows = () => state().rows

describe('native session input persistence', () => {
  it('hands off the draft after persistence and before readers can see the pending input', async () => {
    const storage = memoryOutboxStorage()
    vi.spyOn(storage, 'write').mockRejectedValueOnce(new Error('Disk write failed'))
    install({ storage, send: () => new Promise<void>(() => {}) })
    const target = { deviceId: null, sessionId: 'agent', text: 'my draft', queued: true }
    const accepted = vi.fn(() => ({ persisted: storage.rows.size, visible: rows().length }))
    const handoffsAtPublication: number[] = []
    const visible = () => { if (rows().length) handoffsAtPublication.push(accepted.mock.calls.length) }
    state().listeners.add(visible)
    try {
      await expect(enqueueSessionInput(target, accepted)).rejects.toThrow('Disk write failed')
      expect(accepted).not.toHaveBeenCalled()
      expect(rows()).toEqual([])

      await enqueueSessionInput(target, accepted)
      expect(accepted).toHaveReturnedWith({ persisted: 1, visible: 0 })
      expect(rows()).toMatchObject([{ text: target.text, queued: true }])
      expect(handoffsAtPublication.length).toBeGreaterThan(0)
      expect(handoffsAtPublication).not.toContain(0)
    } finally {
      state().listeners.delete(visible)
    }
  })

  it('honors an explicit custody acceptance even when a later operation reports an error', async () => {
    let attempts = 0
    install({ send: async () => { attempts++; throw new SessionInputAdmissionError('accepted, but notification failed', 'accepted', 'same-code') } })
    await enqueueSessionInput({ deviceId: null, sessionId: 'agent', text: 'already in host custody', queued: false })
    await settle()
    retrySessionInputs(); await settle()
    expect(attempts).toBe(1)
    expect(rows()).toEqual([])
  })

  it.each([undefined, null])('keeps an untyped %s rejection in automatic recovery rather than treating it as acceptance or refusal', async error => {
    install({ send: async () => { throw error } })
    const input = await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'retain this input', queued: false })
    await settle()
    expect(rows()).toEqual([expect.objectContaining({ id: input.id, failure: expect.objectContaining({ code: 'send-failed' }) })])
    expect(rows()[0]!.admission).toBeUndefined()
    expect(senderInputDelivery(rows()[0]!).state).toBe('waiting')
  })

  it('hands definitive refusals to the person across restarts, with independent single-input recovery', async () => {
    const storage = memoryOutboxStorage()
    const attempts: [string, string][] = []
    let refuse = true
    const send = async (input: SessionInput) => {
      attempts.push([input.id, input.text])
      if (refuse) throw new SessionInputAdmissionError('This input is not allowed', 'rejected', 'a-future-host-code')
    }
    install({ send, storage })
    const a = await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'original', queued: false })
    const b = await enqueueSessionInput({ deviceId: 'host', sessionId: 'other', text: 'keep this too', queued: false })
    await settle()
    expect(rows().map(input => input.admission)).toEqual(['rejected', 'rejected'])
    installed!.dispose()
    install({ send, storage }) // restart: a refusal stays the person's
    await installed!.outbox.loaded(); await settle()
    retrySessionInputs(); await settle()
    expect(attempts).toHaveLength(2)
    expect(rows().map(input => inputSendLook(senderInputDelivery(input)))).toEqual(['failed', 'failed'])
    await changeRejectedSessionInput(a.id, { kind: 'edit', text: 'edited' })
    await settle()
    expect(attempts).toHaveLength(2)
    refuse = false
    await retrySessionInput(a.id)
    await settle()
    expect(attempts).toEqual([[a.id, 'original'], [b.id, 'keep this too'], [a.id, 'edited']])
    expect(rows().map(input => input.id)).toEqual([b.id])
    await changeRejectedSessionInput(b.id, { kind: 'discard' })
    expect(rows()).toEqual([])
  })

  it.each(['uncertain', undefined] as const)('automatically recovers a %s result with the same id after its backoff, and keeps it out of manual edits', async admission => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const attempts: string[] = []
    install({ send: async input => {
      attempts.push(input.id)
      if (attempts.length === 1) throw Object.assign(new Error('session not found'), { code: 'session_not_found', ...(admission ? { admission } : {}) })
    } })
    const input = await enqueueSessionInput({ deviceId: null, sessionId: 'agent', text: 'retry the original', queued: false })
    await settle()
    expect(senderInputDelivery(rows()[0]!).state).toBe('waiting')
    await expect(changeRejectedSessionInput(input.id, { kind: 'edit', text: 'unsafe change' })).rejects.toThrow('manual decision')
    await expect(changeRejectedSessionInput(input.id, { kind: 'discard' })).rejects.toThrow('manual decision')
    await vi.advanceTimersByTimeAsync(1_000); await settle()
    expect(attempts).toEqual([input.id, input.id])
    expect(rows()).toEqual([])
  })

  it('shows an input undelivered (red) after three unanswered retries (1 s, 4 s, 15 s), then sends it again on recovery with the same id', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let online = false
    const sent: string[] = []
    install({ send: async input => { sent.push(input.id); if (!online) throw new SessionInputFailureError({ code: 'host-offline' }) } })
    const input = await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'retry me', queued: false })
    await settle()
    expect(rows()[0]).toMatchObject({ failure: { code: 'host-offline' } })
    expect(senderInputDelivery(rows()[0]!).state).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1_000); await settle()
    await vi.advanceTimersByTimeAsync(4_000); await settle()
    expect(sent).toEqual([input.id, input.id, input.id])
    expect(senderInputDelivery(rows()[0]!).state).toBe('waiting')
    await vi.advanceTimersByTimeAsync(15_000); await settle()
    expect(sent).toEqual([input.id, input.id, input.id, input.id])
    expect(rows()[0]).toMatchObject({ undelivered: true, failure: { code: 'host-offline' } })
    expect(rows()[0]!.admission).toBeUndefined()
    expect(rows()).toMatchObject([{ id: input.id, text: 'retry me', undelivered: true, failure: { code: 'host-offline' } }])
    expect(senderInputDelivery(rows()[0]!)).toMatchObject({ state: 'failed', retryable: true })
    // Nothing polls: no timer sends it again.
    await vi.advanceTimersByTimeAsync(120_000); await settle()
    expect(sent).toHaveLength(4)
    online = true
    await retrySessionInputs() // the host came back (OutboxHost kicks on device and session-directory changes)
    await settle()
    expect(sent).toEqual([input.id, input.id, input.id, input.id, input.id])
    expect(rows()).toEqual([])
  })

  it('a manual retry of an undelivered input starts again with a fresh attempt budget', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let calls = 0
    install({ send: async () => { calls++; throw new Error('still offline') } })
    const input = await enqueueSessionInput({ deviceId: null, sessionId: 'agent', text: 'retry me', queued: false })
    await settle(); await vi.advanceTimersByTimeAsync(20_000); await settle()
    expect(rows()[0]).toMatchObject({ undelivered: true })
    await retrySessionInput(input.id)
    await settle()
    expect(calls).toBe(5)
    expect(rows()[0]).toMatchObject({ failure: { code: 'send-failed', message: 'still offline' } })
    expect(rows()[0]!.undelivered).toBeUndefined()
  })

  it.each<SessionInputFailure>([
    { code: 'host-offline' }, { code: 'host-not-ready' }, { code: 'phone-unconfirmed' },
    { code: 'no-acknowledgement' }, { code: 'send-failed', message: 'SSH transport closed' },
  ])('retains automatic custody after $code until acceptance', async failure => {
    const delivered: string[] = []
    let fail = true
    install({ send: async input => {
      if (fail) { fail = false; throw failure.code === 'send-failed' ? new Error(failure.message) : new SessionInputFailureError(failure) }
      delivered.push(input.id)
    } })
    const input = await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'recover automatically', queued: false })
    await settle()
    expect(rows()).toMatchObject([{ id: input.id, text: input.text, failure }])
    expect(senderInputDelivery(rows()[0]!).state).toBe('waiting')
    await retrySessionInputs(); await settle()
    expect(delivered).toEqual([input.id])
    expect(rows()).toEqual([])
  })

  it('preserves runtime attachment references and does not block the following input', async () => {
    const received: SessionInput[] = []
    install({ send: async input => { received.push(input) } })
    const attachments = [{ type: 'attachment', id: 'old-image', mimeType: 'image/png' }] as unknown as SessionInput['attachments']
    await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'read the image', attachments, queued: false })
    await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'following input', queued: false })
    await settle()
    expect(received.map(input => input.text)).toEqual(['read the image', 'following input'])
    expect(received[0]!.attachments).toEqual(attachments)
    expect(rows()).toEqual([])
  })

  it('survives an offline restart and delivers in order automatically with the same identities', async () => {
    const factory = new IDBFactory()
    const storage = openOutboxStorage(factory)
    let online = false
    const received: SessionInput[] = []
    const send = async (input: SessionInput) => { if (!online) throw new Error('offline'); received.push(input) }
    install({ send, storage })
    const a = await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'first', queued: false })
    const b = await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'second', queued: false })
    await settle()
    expect(rows()).toHaveLength(2)
    installed!.dispose()
    online = true
    install({ send, storage: openOutboxStorage(factory) })
    await installed!.outbox.loaded(); await settle()
    await retrySessionInputs(); await settle()
    expect(received.map(input => [input.id, input.text])).toEqual([[a.id, 'first'], [b.id, 'second']])
    expect(rows()).toEqual([])
  })

  it('replays the same id after an acknowledgement is lost, without a second native turn', async () => {
    const hostRows = new Map<string, string>()
    let lost = true
    install({ send: async input => { hostRows.set(input.id, input.text); if (lost) throw new Error('reply lost') } })
    const input = await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'raw user input', queued: false })
    await settle()
    lost = false
    await retrySessionInputs(); await settle()
    expect([...hostRows]).toEqual([[input.id, 'raw user input']])
    expect(rows()).toEqual([])
  })

  it('a host that hangs holds only its own sessions: another session goes at once', async () => {
    const sent: string[] = []
    install({ send: input => input.deviceId === 'stuck-host' ? new Promise<void>(() => {}) : (sent.push(input.text), Promise.resolve()) })
    await enqueueSessionInput({ deviceId: 'stuck-host', sessionId: 'a', text: 'to the hung host', queued: false })
    await enqueueSessionInput({ deviceId: 'stuck-host', sessionId: 'a', text: 'behind it, same session', queued: false })
    await enqueueSessionInput({ deviceId: 'other-host', sessionId: 'b', text: 'another session', queued: false })
    await enqueueSessionInput({ deviceId: 'stuck-host', sessionId: 'c', text: 'another session on the hung host', queued: false })
    await settle()
    expect(sent).toEqual(['another session'])
    expect(rows().map(row => row.text)).toEqual(['to the hung host', 'behind it, same session', 'another session on the hung host'])
  })

  it('aborts an attempt after 30 s without an answer and shows it waiting for acknowledgement', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const calls: string[] = []
    install({ send: input => { calls.push(input.id); return new Promise<void>(() => {}) } })
    const input = await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'silent host', queued: false })
    await settle()
    await vi.advanceTimersByTimeAsync(29_999); await settle()
    expect(rows()[0]!.failure).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1); await settle()
    expect(rows()[0]).toMatchObject({ id: input.id, failure: { code: 'no-acknowledgement' } })
    await vi.advanceTimersByTimeAsync(1_000); await settle()
    expect(calls).toEqual([input.id, input.id])
  })

  it('never drains another account after logout, and keeps the first account\'s rows', async () => {
    const storage = memoryOutboxStorage()
    const sent: string[] = []
    install({ send: async input => { sent.push(input.accountId) ; throw new Error('offline') }, storage })
    await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: 'private', queued: false })
    await settle()
    installed!.setAccount('other')
    await installed!.outbox.loaded(); await settle()
    await retrySessionInputs(); await settle()
    expect(rows()).toEqual([])
    expect(sent.every(account => account === 'owner')).toBe(true)
    expect([...storage.rows.values()].map(row => row.accountId)).toEqual(['owner'])
  })
})

it('keeps an image and its caption in one durable request across a reopened database', async () => {
  const factory = new IDBFactory()
  install({ send: async () => { throw new Error('offline') }, storage: openOutboxStorage(factory) })
  const text = 'look at this\n\n[image.png](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)'
  const input = await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text, queued: false })
  await settle()
  installed!.dispose()
  const received: SessionInput[] = []
  install({ send: async input => { received.push(input) }, storage: openOutboxStorage(factory) })
  await installed!.outbox.loaded(); await settle()
  await retrySessionInputs(); await settle()
  expect(received).toEqual([expect.objectContaining({ id: input.id, text })])
  expect(rows()).toEqual([])
})

it('stores a missing acknowledgement as its failure code and keeps a host refusal in the host words', async () => {
  let send = (_input: SessionInput) => withSessionInputDeadline(new Promise<void>(() => {}), 1)
  install({ send: input => send(input) })
  const input = await enqueueSessionInput({ deviceId: null, sessionId: 'agent', text: 'silent host', queued: false })
  await expect.poll(() => rows()[0]?.failure).toEqual({ code: 'no-acknowledgement' })
  send = async () => { throw new SessionInputAdmissionError('Provider login expired', 'rejected') }
  await retrySessionInputs()
  await expect.poll(() => rows()[0]).toMatchObject({ id: input.id, admission: 'rejected', failure: { code: 'send-failed', message: 'Provider login expired' } })
})

it('moves the previous build\'s session inputs into the outbox once, keeping ids and refusals; a held one is sent for its host to hold', async () => {
  const legacy = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('gugu.session-input-outbox.v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('inputs', { keyPath: ['accountId', 'id'] })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const old: SessionInput[] = [
    { id: 'plain', accountId: 'owner', deviceId: 'host', sessionId: 's', text: 'plain', createdAt: 1 },
    { id: 'held', accountId: 'owner', deviceId: 'host', sessionId: 's', text: 'held', createdAt: 2, queued: true, sendQueue: { order: 2, afterInputId: 'plain' } } as SessionInput,
    { id: 'refused', accountId: 'owner', deviceId: 'host', sessionId: 'r', text: 'refused', createdAt: 3, admission: 'rejected', failure: { code: 'send-failed', message: 'no' } },
    { id: 'someone-else', accountId: 'other', deviceId: 'host', sessionId: 's', text: 'not mine', createdAt: 4 },
  ]
  await new Promise<void>((resolve, reject) => {
    const tx = legacy.transaction('inputs', 'readwrite')
    for (const row of old) tx.objectStore('inputs').put(row)
    tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error)
  })
  legacy.close()
  install({ send: () => new Promise<void>(() => {}) })
  await importLegacyWrites('owner')
  await settle()
  expect(rows().map(row => [row.id, row.admission ?? null])).toEqual(expect.arrayContaining([
    ['plain', null], ['held', null], ['refused', 'rejected'],
  ]))
  expect(rows().find(row => row.id === 'held')).not.toHaveProperty('sendQueue')
  expect(rows().some(row => row.id === 'someone-else')).toBe(false)
  await importLegacyWrites('owner')
  expect(rows()).toHaveLength(3)
})

describe('what a person sees of an input, and the host head', () => {
  const sender = (id: string, createdAt: number, extra: Partial<SessionInput> = {}): SessionInput =>
    ({ id, accountId: 'owner', deviceId: null, sessionId: 'agent', text: `sender ${id}`, createdAt, ...extra })
  const host = (seq: number, messageId: string, state: HostPendingRow['state'], over: Partial<HostPendingRow> = {}): HostPendingRow =>
    ({ seq, messageId, preview: `host ${messageId}`.slice(0, 4), text: `host ${messageId}`, kind: 'session-direct', sentAt: 0, state, failure: null, ...over })

  it('a person sees three looks: refused and undelivered need them; waiting and sending are still being sent', () => {
    const looks = [sender('a', 1), sender('b', 2, { failure: { code: 'host-offline' } }),
      sender('c', 3, { failure: { code: 'no-acknowledgement' }, undelivered: true }),
      sender('d', 4, { failure: { code: 'send-failed', message: 'refused' }, admission: 'rejected' })]
      .map(input => [input.id, senderInputDelivery(input).state, inputSendLook(senderInputDelivery(input))])
    expect(looks).toEqual([['a', 'sending', 'sending'], ['b', 'waiting', 'sending'], ['c', 'failed', 'failed'], ['d', 'failed', 'failed']])
    expect((['sending', 'receiving', 'waiting', 'accepted', 'failed', 'unknown'] as const).map(state => inputSendLook({ state })))
      .toEqual(['sending', 'sending', 'sending', 'delivered', 'failed', 'failed'])
  })

  it('the host head is its first row still to go, going only when nothing holds it', () => {
    const view = (items: ReturnType<typeof host>[], hold: LifeView['hold']): LifeView => ({ sessionId: 's', version: 1, kind: 'dormant', stage: null,
      hold, failure: null, lastExit: null, nativeSession: null, pending: { count: items.length, items } })
    expect(hostHeadRow(view([host(1, 'm', 'accepted')], null))).toBeUndefined()
    expect(hostHeadRow(view([host(2, 'd', 'dispatching'), host(1, 'm', 'accepted'), host(3, 'q', 'queued')], null))).toMatchObject({ messageId: 'd', going: true })
    expect(hostHeadRow(view([host(1, 'q', 'queued')], 'user-stop'))).toMatchObject({ messageId: 'q', going: false })
    expect(hostHeadRow(view([host(1, 'f', 'failed')], 'user-stop'))).toMatchObject({ messageId: 'f', going: false })
  })
})

describe('a turn\'s files go with it, held on this device until it is sent (holdTurnFile)', () => {
  afterEach(() => { place.mockReset(); forgetSentFiles() })

  it('the send puts each in the folder first and the words name the folder file; its copy here is under that file too', async () => {
    place.mockResolvedValue({ itemId: 'folder-item', name: 'brief.txt' })
    const sent: SessionInput[] = []
    install({ send: async input => { sent.push(input) } })
    const held = await holdTurnFile(new File(['hello'], 'brief.txt', { type: 'text/plain' }), { folderChatId: 'agent-dm' })
    expect(sentFileOf(held.itemId)).not.toBeNull()
    const input = await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: `look\n\n[brief.txt](${groupFileLink(held.itemId)})`, queued: false })
    expect(input).toMatchObject({ heldFiles: [{ id: held.itemId, name: 'brief.txt' }], folderChatId: 'agent-dm' })
    await settle()
    expect(place).toHaveBeenCalledExactlyOnceWith(expect.any(File), { chatId: 'agent-dm', owner: 'owner' }, { signal: expect.any(AbortSignal) })
    expect(sent.map(each => each.text)).toEqual([`look\n\n[brief.txt](${groupFileLink('folder-item')})`])
    expect(sentFileOf('folder-item')).not.toBeNull()
    expect(rows()).toEqual([])
  })

  it('a file already in the folder is drawn from here and sent as it is, ❌ put in again', async () => {
    const sent: SessionInput[] = []
    install({ send: async input => { sent.push(input) } })
    const inFolder = { itemId: 'placed-on-attach', name: 'shot.txt' }
    await holdTurnFile(new File(['bytes'], 'shot.txt', { type: 'text/plain' }), { inFolder })
    const text = `[shot.txt](${groupFileLink(inFolder.itemId)})`
    await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text, queued: false })
    await settle()
    expect(place).not.toHaveBeenCalled()
    expect(sent.map(each => each.text)).toEqual([text])
  })

  it('shows a recovering upload as retrying until it settles, with no timer on a failed recovery', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const send = vi.fn(async (_input: SessionInput) => {})
    const { outbox } = install({ send })
    const held = await holdTurnFile(new File(['x'], 'slow.bin'), { folderChatId: 'folder' })
    place.mockRejectedValue(new Error('offline'))
    const input = await enqueueSessionInput({ sessionId: 'agent', deviceId: null, queued: false, text: `[slow.bin](${groupFileLink(held.itemId)})` })
    await settle()
    for (const delay of [1_000, 4_000, 15_000]) { await vi.advanceTimersByTimeAsync(delay); await settle() }
    expect(outbox.get(input.id)?.state).toBe('failed')
    const attempt = Promise.withResolvers<never>()
    place.mockReturnValueOnce(attempt.promise)
    await retrySessionInputs(); await settle()
    expect(senderInputDelivery(rows()[0]!)).toMatchObject({ state: 'sending', retrying: true })
    await retrySessionInput(input.id)
    attempt.reject(new Error('still offline')); await settle()
    await vi.advanceTimersByTimeAsync(600_000); await settle()
    expect(place).toHaveBeenCalledTimes(5)
    expect(senderInputDelivery(rows()[0]!)).toMatchObject({ state: 'failed', retryable: true })
    place.mockResolvedValue({ itemId: 'placed', name: 'slow.bin' })
    await retrySessionInput(input.id); await settle()
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: input.id }))
    expect(rows()).toEqual([])
  })

  it('aborts folder placement when the sender discards an in-flight input', async () => {
    const send = vi.fn(async (_input: SessionInput) => {})
    const { outbox } = install({ send })
    const held = await holdTurnFile(new File(['x'], 'slow.bin'), { folderChatId: 'folder' })
    const aborted = vi.fn()
    place.mockImplementation((_file, _scope, options) => new Promise((_, reject) => {
      options?.signal.addEventListener('abort', () => { aborted(); reject(options.signal.reason) }, { once: true })
    }))
    const input = await enqueueSessionInput({ sessionId: 'agent', deviceId: null, queued: false, text: `[slow.bin](${groupFileLink(held.itemId)})` })
    await settle()
    expect(place).toHaveBeenCalledOnce()
    await outbox.discard(input.id); await settle()
    expect(aborted).toHaveBeenCalledOnce()
    expect(rows()).toEqual([])
    expect(send).not.toHaveBeenCalled()
  })

  it('an exhausted folder upload fails visibly before any host receipt; recovery still sends it once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const send = vi.fn(async (_input: SessionInput) => {})
    const { outbox } = install({ send })
    const held = await holdTurnFile(new File(['x'], 'large.txt'), { folderChatId: 'folder' })
    place.mockRejectedValue(new Error('upload interrupted'))
    const input = await enqueueSessionInput({ sessionId: 'agent', deviceId: null, queued: false, text: `[large.txt](${groupFileLink(held.itemId)})` })
    await enqueueSessionInput({ sessionId: 'agent', deviceId: null, queued: false, text: 'next' })
    await settle()
    expect(senderInputDelivery(rows()[0]!).state).toBe('waiting')
    expect(send).not.toHaveBeenCalled()
    for (const delay of [1_000, 4_000, 15_000]) { await vi.advanceTimersByTimeAsync(delay); await settle() }
    expect(outbox.items()).toMatchObject([{ state: 'failed', attempts: 4 }])
    expect(send.mock.calls.map(([row]) => row.text)).toEqual(['next'])
    expect(senderInputDelivery(rows()[0]!)).toMatchObject({ state: 'failed', retryable: true })
    expect(rows()[0]!.admission).toBeUndefined()
    place.mockResolvedValue({ itemId: 'placed', name: 'large.txt' })
    await retrySessionInputs(); await settle()
    expect(send.mock.calls.map(([row]) => row.id)).toEqual([expect.any(String), input.id])
    expect(rows()).toEqual([])
  })

  it('a file the folder refuses keeps the message, words and file, and sending again puts it in once', async () => {
    const sent: SessionInput[] = []
    install({ send: async input => { sent.push(input) } })
    const held = await holdTurnFile(new File(['hello'], 'brief.txt', { type: 'text/plain' }), { folderChatId: 'agent-dm' })
    place.mockRejectedValueOnce(new Error('network down')).mockResolvedValue({ itemId: 'folder-item', name: 'brief.txt' })
    await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: `look\n\n[brief.txt](${groupFileLink(held.itemId)})`, queued: false })
    await settle()
    expect(sent).toEqual([])
    expect(rows()).toHaveLength(1)
    expect(rows()[0]!.failure).toBeTruthy()
    retrySessionInputs(); await settle()
    expect(sent.map(each => each.text)).toEqual([`look\n\n[brief.txt](${groupFileLink('folder-item')})`])
    expect(place).toHaveBeenCalledTimes(2)
    expect(rows()).toEqual([])
  })

  // A picture's first frame is its final shape: it is measured before its link is answered, as a chat's send is (gugu#4903).
  const heldSize = (itemId: string) => ({ known: knownPictureSize(`file:${itemId}`), copy: sentFilePreview({ kind: 'item', itemId }, itemId)?.size })

  it('a picture is measured before its link is answered, once from when it was picked, and the folder file it becomes keeps that size', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1600, height: 1000, close() {} })))
    try {
      place.mockResolvedValue({ itemId: 'folder-picture', name: 'photo.png' })
      const sent: SessionInput[] = []
      install({ send: async input => { sent.push(input) } })
      const [picked] = createAttachmentFileSelection(() => {}).choose([new File(['png'], 'photo.png', { type: 'image/png' })], false)
      expect(createImageBitmap).toHaveBeenCalledOnce() // decoding starts when it is picked
      const held = await holdTurnFile(picked!.file, { folderChatId: 'agent-dm' })
      const size = { width: 1600, height: 1000 }
      expect(heldSize(held.itemId)).toEqual({ known: size, copy: size })
      await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: `![Image 1](${groupFileLink(held.itemId)}) look`, queued: false })
      await settle()
      expect(sent.map(each => each.text)).toEqual([`![Image 1](${groupFileLink('folder-picture')}) look`])
      expect(heldSize('folder-picture')).toEqual({ known: size, copy: size })
      // The size goes to the host with the words (the send request's `pictureSizes`), for every other reader.
      expect(linkedPictureSizes(sent[0]!.text)).toEqual({ 'folder-picture': size })
      expect(createImageBitmap).toHaveBeenCalledOnce()
    } finally { vi.unstubAllGlobals() }
  })

  it('a picture that cannot be decoded is sent all the same, with no size', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new DOMException('The source image could not be decoded.', 'InvalidStateError') }))
    try {
      place.mockResolvedValue({ itemId: 'folder-broken', name: 'broken.png' })
      const sent: SessionInput[] = []
      install({ send: async input => { sent.push(input) } })
      const held = await holdTurnFile(new File(['not a png'], 'broken.png', { type: 'image/png' }), { folderChatId: 'agent-dm' })
      expect(heldSize(held.itemId)).toEqual({ known: undefined, copy: undefined })
      expect(sentFileOf(held.itemId)).not.toBeNull()
      await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: `![Image 1](${groupFileLink(held.itemId)})`, queued: false })
      await settle()
      expect(sent.map(each => each.text)).toEqual([`![Image 1](${groupFileLink('folder-broken')})`])
      expect(linkedPictureSizes(sent[0]!.text)).toBeUndefined()
      expect(rows()).toEqual([])
    } finally { vi.unstubAllGlobals() }
  })

  it('a held file whose bytes are gone with a restart is chosen again: ❌ sent as a dead link', async () => {
    const storage = memoryOutboxStorage()
    install({ send: async () => { throw new SessionInputFailureError({ code: 'host-offline' }) }, storage })
    const held = await holdTurnFile(new File(['hello'], 'brief.txt', { type: 'text/plain' }), { folderChatId: 'agent-dm' })
    place.mockRejectedValue(new Error('network down'))
    await enqueueSessionInput({ deviceId: 'host', sessionId: 'agent', text: `[brief.txt](${groupFileLink(held.itemId)})`, queued: false })
    await settle()
    installed!.dispose()
    forgetSentFiles() // the run that held the bytes is gone
    place.mockReset()
    const sent: SessionInput[] = []
    install({ send: async input => { sent.push(input) }, storage })
    await installed!.outbox.loaded(); await settle()
    retrySessionInputs(); await settle()
    expect(sent).toEqual([])
    expect(installed!.outbox.items().map(item => item.failure?.reason)).toEqual(['needs-file'])
    expect(rows()[0]!.admission).toBe('rejected')
  })
})
