// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act } from 'react'
import * as notices from '@/lib/notices'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TimelineAfterResult, TimelineOlderResult, TimelineSnapshot } from '@gugu/session-core/session-record/contract'
import {
  useTimelineSession,
  type AgentWatchSession,
  type FirstPrompt,
  type SessionpageTimelineClient,
} from '@/components/session-watch/use-timeline-session'
import { createReactHarness, deferred } from '../../../support/testHarness'

function snapshot(epoch: string, turnId: string): TimelineSnapshot {
  return {
    cursor: { epoch, seq: 10 },
    turns: [{ id: turnId, seq: 10, initiator: 'user', startedAt: 0, items: [] }],
    settlements: [],
    hasOlder: true,
  }
}

function wire() {
  let receive: ((result: TimelineAfterResult) => void) | undefined
  let onLink: ((open: boolean) => void) | undefined
  const client = {
    pages: { lean: 'folded' },
    keeps: true,
    fetchSnapshot: vi.fn<SessionpageTimelineClient['fetchSnapshot']>().mockResolvedValue(snapshot('a', 'tail')),
    fetchAfter: vi.fn<SessionpageTimelineClient['fetchAfter']>(),
    fetchOlder: vi.fn<SessionpageTimelineClient['fetchOlder']>(),
    subscribeSession: vi.fn<SessionpageTimelineClient['subscribeSession']>().mockResolvedValue(undefined),
    unsubscribeSession: vi.fn<SessionpageTimelineClient['unsubscribeSession']>().mockResolvedValue(undefined),
    subscribeSessionErrors: () => () => undefined,
    subscribeSessionEvents: vi.fn<SessionpageTimelineClient['subscribeSessionEvents']>((_device, _id, listener) => {
      receive = listener
      return () => { receive = undefined }
    }),
    onLinkChange: vi.fn<SessionpageTimelineClient['onLinkChange']>((_device, listener) => {
      onLink = listener
      return () => { onLink = undefined }
    }),
    sendSessionText: vi.fn<SessionpageTimelineClient['sendSessionText']>().mockResolvedValue(undefined),
    cancelSessionTurn: vi.fn<SessionpageTimelineClient['cancelSessionTurn']>().mockResolvedValue({ cancelled: true }),
    respondToSettlement: vi.fn<SessionpageTimelineClient['respondToSettlement']>(),
  } satisfies SessionpageTimelineClient
  return { client, push: (result: TimelineAfterResult) => receive?.(result), changeLink: (open: boolean) => onLink?.(open) }
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); vi.useRealTimers() })

function reader(client: SessionpageTimelineClient, name: string) {
  let current: AgentWatchSession | undefined
  function Reader({ sessionId, firstPrompt }: { sessionId: string | null; firstPrompt?: FirstPrompt }) {
    current = useTimelineSession(client, 'reader', name, sessionId, true, firstPrompt)
    return null
  }
  return {
    render: (sessionId: string | null = 'session', firstPrompt?: FirstPrompt) =>
      harness.render(<Reader sessionId={sessionId} firstPrompt={firstPrompt} />),
    read: () => {
      if (!current) throw new Error('The timeline reader has not rendered')
      return current
    },
  }
}

it('reads a folded snapshot, registers events before subscribing, and stops that subscription on detach', async () => {
  const { client } = wire()
  const view = reader(client, 'folded-device')
  await view.render()
  await vi.waitFor(() => expect(view.read()).toMatchObject({ phase: 'ready', link: 'ok' }))
  expect(client.fetchSnapshot).toHaveBeenCalledWith('folded-device', 'session', undefined, 'folded')
  const id = client.subscribeSessionEvents.mock.calls[0][1]
  expect(client.subscribeSession).toHaveBeenCalledWith('folded-device', 'session', id, { epoch: 'a', seq: 10 }, 'folded')
  expect(client.subscribeSessionEvents.mock.invocationCallOrder[0]).toBeLessThan(client.subscribeSession.mock.invocationCallOrder[0])
  await view.render(null)
  expect(client.unsubscribeSession).toHaveBeenCalledWith('folded-device', id)
})

it('drops a snapshot that arrives after detaching', async () => {
  const { client } = wire()
  const request = deferred<TimelineSnapshot>()
  client.fetchSnapshot.mockReturnValue(request.promise)
  const view = reader(client, 'late-snapshot-device')
  await view.render()
  await vi.waitFor(() => expect(client.fetchSnapshot).toHaveBeenCalledOnce())
  await view.render(null)
  await act(async () => { request.resolve(snapshot('a', 'late')) })
  expect(client.subscribeSession).not.toHaveBeenCalled()
  expect(client.unsubscribeSession).toHaveBeenCalledOnce()
})

it('keeps a first prompt and removes only the optimistic row for a rejected send', async () => {
  const { client } = wire()
  const view = reader(client, 'send-device')
  const failedSend = deferred<void>()
  client.sendSessionText.mockReturnValue(failedSend.promise)
  await view.render('session', { id: 'first-prompt', text: 'First prompt', sentAt: 3 })
  await vi.waitFor(() => expect(view.read().link).toBe('ok'))
  let send!: Promise<void>
  await act(async () => { send = view.read().send('  Next message  ') })
  expect(client.sendSessionText).toHaveBeenCalledWith('send-device', 'session', 'Next message')
  expect(view.read().pendingSends.map((pending) => pending.text)).toEqual(['First prompt', 'Next message'])
  expect(view.read().sending).toBe(true)
  await act(async () => {
    failedSend.reject(Object.assign(new Error('Send was rejected'), { code: 'offline' }))
    await expect(send).rejects.toThrow('Send was rejected')
  })
  expect(view.read()).toMatchObject({ sending: false, phase: 'ready', error: null, actionError: 'Send was rejected (offline)' })
  expect(view.read().pendingSends.map((pending) => pending.id)).toEqual(['first-prompt'])
  await act(async () => { view.read().dismissActionError() })
  expect(view.read().actionError).toBeNull()
})

it('shares an older-page request and prepends the result only once', async () => {
  const { client } = wire()
  const view = reader(client, 'older-device')
  const request = deferred<TimelineOlderResult>()
  client.fetchOlder.mockReturnValue(request.promise)
  await view.render()
  await vi.waitFor(() => expect(view.read().link).toBe('ok'))
  await act(async () => {
    const reads = [view.read().loadOlder(), view.read().loadOlder()]
    request.resolve({ epoch: 'a', turns: [{ ...snapshot('a', 'older').turns[0], seq: 2 }], hasOlder: false })
    await Promise.all(reads)
  })
  expect(client.fetchOlder).toHaveBeenCalledExactlyOnceWith('older-device', 'session', 'tail', undefined, 'folded', undefined)
  expect(view.read().timeline.turns.map((turn) => turn.id)).toEqual(['older', 'tail'])
  await act(async () => { await view.read().loadOlder() })
  expect(client.fetchOlder).toHaveBeenCalledTimes(1)
})

it('reports an older-page failure separately and retires it on retry without clearing a send failure', async () => {
  const notify = vi.spyOn(notices, 'notify').mockReturnValue('notice')
  const dismiss = vi.spyOn(notices, 'dismissNotice').mockImplementation(() => {})
  const { client } = wire()
  const view = reader(client, 'older-retry')
  client.fetchOlder.mockRejectedValueOnce(new Error('History interrupted')).mockResolvedValueOnce({
    epoch: 'a', turns: [{ ...snapshot('a', 'older').turns[0], seq: 2 }], hasOlder: false,
  })
  await view.render()
  await vi.waitFor(() => expect(view.read().link).toBe('ok'))
  client.sendSessionText.mockRejectedValueOnce(new Error('Not sent'))
  await act(async () => { await expect(view.read().send('Hello')).rejects.toThrow('Not sent') })
  await act(async () => { await view.read().loadOlder() })
  expect(view.read().actionError).toBe('Not sent')
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tier: 'error', description: 'History interrupted' }))
  const key = notify.mock.calls[0][0].key
  expect(key).toBeTruthy()
  expect(dismiss).not.toHaveBeenCalledWith(key)
  await act(async () => { await view.read().loadOlder() })
  expect(client.fetchOlder).toHaveBeenCalledTimes(2)
  expect(view.read().timeline.turns.map(turn => turn.id)).toEqual(['older', 'tail'])
  expect(dismiss).toHaveBeenCalledWith(key)
  expect(view.read().actionError).toBe('Not sent')
})

it('says the history above is missing when the host let it go (olderLost), and keeps saying so', async () => {
  const notify = vi.spyOn(notices, 'notify').mockReturnValue('notice')
  const dismiss = vi.spyOn(notices, 'dismissNotice').mockImplementation(() => {})
  const { client } = wire()
  const view = reader(client, 'older-lost')
  client.fetchOlder.mockResolvedValue({ epoch: 'a', turns: [], hasOlder: false, olderLost: true })
  await view.render()
  await vi.waitFor(() => expect(view.read().link).toBe('ok'))
  await act(async () => { await view.read().loadOlder() })
  expect(view.read().timeline).toMatchObject({ hasOlder: false, olderLost: true })
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tier: 'error', title: translateSessionMessage('transcript.condition.historyFailed') }))
  expect(dismiss).not.toHaveBeenCalled()
})

it('drops an older page queued before a new host epoch and ignores pushes from the retired epoch', async () => {
  const { client, push } = wire()
  const view = reader(client, 'reset-device')
  const request = deferred<TimelineOlderResult>()
  client.fetchOlder.mockReturnValue(request.promise)
  await view.render()
  await vi.waitFor(() => expect(view.read().link).toBe('ok'))
  await act(async () => {
    const read = view.read().loadOlder()
    push({ ok: false, reset: 'epoch_changed', snapshot: snapshot('b', 'replacement') })
    push({ ok: false, reset: 'epoch_changed', snapshot: snapshot('a', 'retired') })
    request.resolve({ epoch: 'a', turns: snapshot('a', 'older').turns, hasOlder: false })
    await read
  })
  expect(view.read().timeline.turns.map((turn) => turn.id)).toEqual(['replacement'])
  expect(view.read().timeline.cursor).toEqual({ epoch: 'b', seq: 10 })
})

it('keeps the cursor through a link loss and subscribes again when the link opens', async () => {
  const { client, changeLink } = wire()
  const view = reader(client, 'link-device')
  await view.render()
  await vi.waitFor(() => expect(view.read().link).toBe('ok'))
  const firstId = client.subscribeSession.mock.calls[0][2]
  await act(async () => { changeLink(false) })
  expect(view.read()).toMatchObject({ link: 'lost', phase: 'ready' })
  await act(async () => { changeLink(true) })
  await vi.waitFor(() => expect(client.subscribeSession).toHaveBeenCalledTimes(2))
  const secondId = client.subscribeSession.mock.calls[1][2]
  expect(secondId).not.toBe(firstId)
  expect(client.unsubscribeSession).toHaveBeenCalledWith('link-device', firstId)
  expect(client.subscribeSession).toHaveBeenLastCalledWith('link-device', 'session', secondId, { epoch: 'a', seq: 10 }, 'folded')
  expect(client.fetchSnapshot).toHaveBeenCalledTimes(1)
  expect(view.read().link).toBe('ok')
})

it('a new session whose record is not written yet shows its stand-in and takes the record its subscription pushes, with no clock', async () => {
  // The host answers with the stand-in and pushes the record, reset and whole, the moment it is written (@@@record-arrival).
  vi.useFakeTimers()
  const { client, push } = wire()
  client.fetchSnapshot.mockResolvedValueOnce(snapshot('stand-in:session', 'first-message'))
  const view = reader(client, 'new-session-device')
  await view.render()
  await act(async () => { await vi.advanceTimersByTimeAsync(400) })
  expect(view.read()).toMatchObject({ waitingForRecord: true, phase: 'ready', error: null })
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
  expect(client.fetchSnapshot, 'nothing reads again on a clock').toHaveBeenCalledTimes(1)
  await act(async () => { push({ ok: false, reset: 'epoch_changed', snapshot: snapshot('record', 'tail') }) })
  expect(view.read()).toMatchObject({ waitingForRecord: false, phase: 'ready', link: 'ok' })
  expect(view.read().timeline.cursor).toEqual({ epoch: 'record', seq: 10 })
  expect(client.fetchSnapshot).toHaveBeenCalledTimes(1)
})
