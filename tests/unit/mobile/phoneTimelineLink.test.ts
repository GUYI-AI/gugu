// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { freshLink } from '../../support/freshLink'

/** A conversation watched on the phone asks its machine again and again; the document's link says when a wait is over. */
const asked = vi.hoisted(() => ({ at: [] as number[], fails: false }))
vi.mock('../../../apps/desktop/src/mobile/local-agent/phoneHostRpc', () => ({ invokePhoneHost: async () => {
  asked.at.push(Date.now())
  if (asked.fails) throw new Error('no answer')
  return { ok: true, batch: { cursor: 'c' } }
} }))
const { phoneTimelineClient } = await import('../../../apps/desktop/src/mobile/local-agent/phoneTimelineClient')
const { link } = await import('../../../apps/desktop/src/lib/connection/link')

let stop: () => void
beforeEach(async () => {
  vi.useFakeTimers()
  freshLink()
  Object.assign(asked, { at: [], fails: false })
  stop = phoneTimelineClient.onLinkChange('phone-host', () => undefined)
  await phoneTimelineClient.subscribeSession('phone-host', 's1', 'sub', 'c' as never)
  await vi.advanceTimersByTimeAsync(0)
})
afterEach(() => { stop(); void phoneTimelineClient.unsubscribeSession('phone-host', 'sub'); vi.useRealTimers() })

it('what failed goes at once when the link is back, or the person is; the system\'s own word changes nothing', async () => {
  asked.fails = true
  await vi.advanceTimersByTimeAsync(120_000)
  const before = asked.at.length
  window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(asked.at).toHaveLength(before)
  link.appReturned()
  await vi.advanceTimersByTimeAsync(0)
  expect(asked.at).toHaveLength(before + 1)
  link.os(false)
  asked.fails = false
  link.os(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(asked.at).toHaveLength(before + 2)
})

it('while it is answered a return asks nothing more', async () => {
  const before = asked.at.length
  link.appReturned()
  await vi.advanceTimersByTimeAsync(0)
  expect(asked.at).toHaveLength(before)
})
