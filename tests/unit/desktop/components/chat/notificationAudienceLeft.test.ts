// @vitest-environment jsdom
// @@@roster-delta: a person leaving is taken out of what a draft would notify, with nothing read.
import { describe, expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => vi.fn(async () => ({ data: { directed: false, everyone: false, everyoneAccepted: true, recipientIds: ['ann', 'bob'], activeIds: ['bot'], agentIds: ['bot'], rawActiveCount: 1, blockedCount: 0 }, error: null })))
vi.mock('@/lib/supabase', () => ({ chatDb: { rpc } }))
;(await import('@/lib/replica')).followRendererSession('SIGNED_IN', 'me')
const { leftNotificationAudience, notificationAudience } = await import('@/components/chat/notificationAudience')

describe('who a draft would notify', () => {
  it('loses a person who left without asking the server again', async () => {
    const stop = notificationAudience.hold('g1', null, null, null)
    try {
      await notificationAudience.fetch('g1', null, null, null)
      expect(rpc).toHaveBeenCalledTimes(1)
      leftNotificationAudience('g1', ['bob'])
      expect(notificationAudience.peek('g1', null, null, null)).toMatchObject({ state: 'value', value: { recipientIds: ['ann'], activeIds: ['bot'], agentIds: ['bot'] } })
      expect(rpc).toHaveBeenCalledTimes(1)
    } finally { stop() }
  })
})
