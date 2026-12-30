import { afterEach, expect, it, vi } from 'vitest'
import { createPieceJoiner } from './session-host-device-frames'
import { noteSubscribeSend, noteSyncFrame, TimelineSyncTiming } from './timeline-sync-timing'

afterEach(() => { vi.restoreAllMocks() })

it('keeps the confirming frame separate from the subscribe reply, even when unpacking holds back the reply', async () => {
  let now = 1
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const input = { subscriptionId: 'do-not-log' }
  const timing = new TimelineSyncTiming(input.subscriptionId)
  now = 2
  noteSubscribeSend(input)
  const seen: string[] = []
  const join = createPieceJoiner((frame, receipt) => {
    seen.push(String(frame))
    if (frame === 'push') noteSyncFrame({ t: 'event', channel: 'session-timeline:push.do-not-log', data: { ...input, result: {}, syncHostMs: 3 } }, receipt)
    else noteSyncFrame({ t: 'result', id: 1, ok: true, value: { ok: true, value: { ...input, current: false } } }, receipt)
  }, { read: async text => { now += 2; return text }, failed: e => { throw e } })
  now = 9
  join([{ z: 'pu', p: 0, n: 2 }], 8)
  now = 11
  join([{ z: 'sh', p: 1, n: 2 }, { f: 'reply' }], 7)
  now = 12
  await vi.waitFor(() => expect(seen).toEqual(['push', 'reply']))
  now = 18
  expect(timing.finish('delta', 15)).toEqual({
    round: timing.round, source: 'delta', hostMs: 3, callToSendMs: 1, sendToFirstPieceMs: 5,
    piecesMs: 4, orderedWaitMs: 1, unpackMs: 2, packed: true, decodeToDispatchMs: 1, applyMs: 3, callToApplyMs: 17,
  })
})

it('keeps missing, invalid, unrelated and retired measurements out of the next run', () => {
  const first = new TimelineSyncTiming('one')
  first.stop()
  const next = new TimelineSyncTiming('two')
  noteSubscribeSend({ subscriptionId: 'one' })
  noteSyncFrame({ t: 'result', id: 1, ok: true, value: { value: { subscriptionId: 'one', syncHostMs: 7 } } })
  noteSyncFrame({ t: 'result', id: 2, ok: true, value: { value: { subscriptionId: 'two', current: true, syncHostMs: -2 } } })
  noteSyncFrame({ t: 'event', channel: 'session-timeline:push.one', data: { subscriptionId: 'two', result: {}, syncHostMs: 5 } })
  expect(next.push).toBeUndefined()
  expect(first.sent).toBeUndefined()
  expect(next.finish('current', performance.now())).toMatchObject({ hostMs: null, piecesMs: null, callToSendMs: null })
})
