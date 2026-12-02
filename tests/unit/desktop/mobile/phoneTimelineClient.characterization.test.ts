// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimelineAfterResult } from '@gugu/session-core/session-record/contract'
import { phoneTimelineClient } from '@/mobile/local-agent/phoneTimelineClient'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@/mobile/local-agent/phoneHostRpc', () => ({ invokePhoneHost: invoke }))
vi.mock('@/mobile/local-agent/phoneSessionSend', () => ({ sendPhoneSessionText: vi.fn() }))

const client = phoneTimelineClient
const cursor = { epoch: 'epoch', seq: 10 }

function delta(seq: number): TimelineAfterResult {
  return { ok: true, batch: { from: seq - 1, cursor: { epoch: 'epoch', seq }, turns: [], removedTurnIds: [], settlements: [] } }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
})

afterEach(() => { vi.useRealTimers() })

describe('phone timeline polling', () => {
  it('fetches a starting cursor when absent and uses each response cursor for the next poll', async () => {
    const event = vi.fn()
    const off = client.subscribeSessionEvents('device', 'snapshot-start', event)
    try {
      invoke.mockResolvedValueOnce({ cursor }).mockResolvedValueOnce(delta(11)).mockResolvedValueOnce(delta(12))
      await client.subscribeSession('device', 'session', 'snapshot-start', null)
      await vi.advanceTimersByTimeAsync(800)
      expect(invoke.mock.calls).toEqual([
        ['device', 'sessionTimeline.sessionSnapshot', [{ conversationId: 'session', trim: true }]],
        ['device', 'sessionTimeline.sessionAfter', [{ conversationId: 'session', cursor, trim: true, terminalPatch: true }]],
        ['device', 'sessionTimeline.sessionAfter', [{ conversationId: 'session', cursor: { epoch: 'epoch', seq: 11 }, trim: true, terminalPatch: true }]],
      ])
      expect(event.mock.calls).toEqual([[delta(11)], [delta(12)]])
    } finally { off() }
  })

  it('backs off after a second failure and reports link recovery once the poll succeeds', async () => {
    const broken = new Error('offline')
    const onError = vi.fn()
    const onLink = vi.fn()
    const offError = client.subscribeSessionErrors?.('device', 'retry', onError)
    if (!offError) throw new Error('Missing phone timeline error subscription')
    const offLink = client.onLinkChange('device', onLink)
    try {
      invoke.mockRejectedValueOnce(broken).mockRejectedValueOnce(broken).mockResolvedValueOnce(delta(11))
      await client.subscribeSession('device', 'session', 'retry', cursor)
      await vi.advanceTimersByTimeAsync(0)
      expect(invoke).toHaveBeenCalledTimes(2)
      expect(onError.mock.calls).toEqual([[broken], [broken]])
      expect(onLink.mock.calls).toEqual([[false]])
      await vi.advanceTimersByTimeAsync(4_999)
      expect(invoke).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(invoke).toHaveBeenCalledTimes(3)
      expect(onLink.mock.calls).toEqual([[false], [true]])
    } finally {
      await client.unsubscribeSession('device', 'retry')
      offError()
      offLink()
    }
  })

  it('discards a pending reply and leaves no poll after unsubscribe', async () => {
    const after = Promise.withResolvers<TimelineAfterResult>()
    const event = vi.fn()
    const off = client.subscribeSessionEvents('device', 'closed', event)
    try {
      invoke.mockReturnValueOnce(after.promise)
      await client.subscribeSession('device', 'session', 'closed', cursor)
      await client.unsubscribeSession('device', 'closed')
      after.resolve(delta(11))
      await vi.advanceTimersByTimeAsync(10_000)
      expect(event).not.toHaveBeenCalled()
      expect(invoke).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally { off() }
  })
})
