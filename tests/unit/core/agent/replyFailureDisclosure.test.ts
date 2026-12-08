import { afterEach, describe, expect, it, vi } from 'vitest'
import { deliveryDisclosureMessage, postDeliveryDisclosureRow } from '@gugu/core/local/agent/agentInboxReader'
import { turnFailureDetail, turnFailureSummary } from '@gugu/core/shared/replyFailure'

vi.mock('@gugu/core/cloud/config', () => ({ getSupabaseUrl: () => 'https://failure.invalid', getSupabaseAnonKey: () => 'test-anon' }))
vi.mock('@gugu/core/shared/egress', async original => ({ ...await original<typeof import('@gugu/core/shared/egress')>(),
  egress: { fetch: (input: string | URL | Request, init?: RequestInit) => fetch(input, init), webSocket: vi.fn() },
}))
afterEach(() => vi.unstubAllGlobals())
const source = { agentUserId: 'agent', chatId: 'group', threadRootId: null, key: 'first', reason: 'network' as const }

describe('persisted group failure disclosure', () => {
  it('an unclassified failure carries its raw error, as written, after the fixed sentence', () => {
    const raw = 'Missing environment variable: ikun\n  at /home/me/.codex/config.toml'
    const row = deliveryDisclosureMessage({ ...source, reason: 'generic', detail: raw })
    expect(row.content.startsWith('This reply could not be completed.')).toBe(true)
    expect(turnFailureDetail(row.content)).toBe(raw)
    expect(turnFailureDetail(deliveryDisclosureMessage(source).content)).toBeNull()
  })

  it.each([
    ['{"error": {"message": "Unsupported parameter: x", "code": "bad"}}\ncode=-32603, codexErrorInfo=other', 'Unsupported parameter: x'],
    ['{"message": "top-level message"} trailing', 'top-level message'],
    ['{"detail": "no message here"}\nsecond line', '{"detail": "no message here"}'],
    ['{not json\nsecond line', '{not json'],
    ['Missing environment variable: ikun\n  at config.toml', 'Missing environment variable: ikun'],
  ])('the card line of %j is %j', (detail, line) => {
    expect(turnFailureSummary(detail)).toBe(line)
  })

  it('answers the one person who asked by quoting their message and addressing them; nobody asked, nobody is addressed', () => {
    const row = deliveryDisclosureMessage(source, [{ userId: 'human', messageIds: ['source'] }])
    expect(row.reply_to_message_id).toBe('source')
    expect(row.to_user_ids).toEqual(['human'])
    expect(row.content).not.toContain('@')
    expect(deliveryDisclosureMessage(source, [{ userId: 'human', messageIds: ['one', 'two'] }])).not.toHaveProperty('reply_to_message_id')
    expect(deliveryDisclosureMessage(source, [{ userId: 'a', messageIds: ['one'] }, { userId: 'b', messageIds: ['two'] }])).not.toHaveProperty('reply_to_message_id')
    expect(deliveryDisclosureMessage(source)).not.toHaveProperty('to_user_ids')
    expect(deliveryDisclosureMessage(source)).not.toHaveProperty('reply_to_message_id')
  })

  /** A fake cloud timeline: incident reads return the agent's rows newest first; POSTs append. */
  function timeline(initial: Array<Record<string, unknown>> = []) {
    const rows = [...initial]
    const written: Array<Record<string, unknown>> = []
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (raw, options) => {
      if (options?.method !== 'POST') {
        const query = new URL(String(raw)).searchParams
        expect(query.get('sender_user_id')).toBe('eq.agent')
        expect(query.get('thread_root_id')).toBe('is.null')
        expect(query.get('order')).toBe('seq.desc')
        return Response.json([...rows].reverse())
      }
      const row = JSON.parse(String(options.body)); written.push(row); rows.push(row)
      return new Response('', { status: 201 })
    }))
    return { rows, written }
  }
  const asked = (userId: string, messageId: string) => ({ ...source, addressed: [{ userId, messageIds: [messageId] }] })

  it('answers each person once per window, across a host-module restart; the agent\'s own reply opens the next window', async () => {
    const cloud = timeline()
    await postDeliveryDisclosureRow({ ...asked('human', 'm1'), key: 'first' }, 'token')
    expect(cloud.written[0]).toMatchObject({ to_user_ids: ['human'], reply_to_message_id: 'm1' })
    vi.resetModules()
    const restarted = await import('@gugu/core/local/agent/agentInboxReader')
    await restarted.postDeliveryDisclosureRow({ ...asked('human', 'm2'), key: 'second' }, 'token')
    expect(cloud.written).toHaveLength(1)
    // Someone else asking in the same window gets their own answer.
    await restarted.postDeliveryDisclosureRow({ ...asked('other', 'm3'), key: 'third' }, 'token')
    expect(cloud.written[1]).toMatchObject({ to_user_ids: ['other'], reply_to_message_id: 'm3' })
    cloud.rows.push({ id: 'reply', content_type: 'text', sender_user_id: 'agent', client_message_id: 'reply', content: 'hi', to_user_ids: null })
    await restarted.postDeliveryDisclosureRow({ ...asked('human', 'm4'), key: 'fourth' }, 'token')
    expect(cloud.written[2]).toMatchObject({ to_user_ids: ['human'], reply_to_message_id: 'm4' })
  })

  it('a different limit or a new reset time is a new window', async () => {
    const cloud = timeline()
    const quota = { ...asked('human', 'm1'), reason: 'fiveHourQuota' as const, quotaResetAt: Date.parse('2026-12-08T10:00:00.000Z') }
    await postDeliveryDisclosureRow({ ...quota, key: 'a' }, 'token')
    await postDeliveryDisclosureRow({ ...quota, key: 'b' }, 'token')
    expect(cloud.written).toHaveLength(1)
    await postDeliveryDisclosureRow({ ...quota, key: 'c', quotaResetAt: Date.parse('2026-12-08T15:00:00.000Z') }, 'token')
    await postDeliveryDisclosureRow({ ...quota, key: 'd', reason: 'weeklyQuota' }, 'token')
    expect(cloud.written.map(row => row.client_message_id)).toEqual([
      expect.stringMatching(/:fiveHourQuota$/), expect.stringMatching(/:fiveHourQuota$/), expect.stringMatching(/:weeklyQuota$/),
    ])
  })

  it('an unaddressed failure is said once per window too', async () => {
    const cloud = timeline()
    await postDeliveryDisclosureRow({ ...source, key: 'a' }, 'token')
    await postDeliveryDisclosureRow({ ...source, key: 'b' }, 'token')
    expect(cloud.written).toHaveLength(1)
    expect(cloud.written[0]).not.toHaveProperty('to_user_ids')
  })

  it('a waiting delivery (undelivered) is never deduplicated: each says its own message is held', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('', { status: 201 }))
    vi.stubGlobal('fetch', fetcher)
    await postDeliveryDisclosureRow({ ...source, reason: 'undelivered', key: 'a' }, 'token')
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0]![1]?.method).toBe('POST')
  })

  it.each([403, 500])('still answers everyone it would when the incident read returns HTTP %s', async status => {
    const fetcher = vi.fn<typeof fetch>(async (_raw, options) => new Response('', {
      status: options?.method === 'POST' ? 201 : status,
    }))
    vi.stubGlobal('fetch', fetcher)
    await postDeliveryDisclosureRow(asked('human', 'source'), 'token')
    expect(fetcher).toHaveBeenCalledTimes(2)
    const post = fetcher.mock.calls[1]!
    expect(post[1]?.method).toBe('POST')
    const row = JSON.parse(String(post[1]!.body))
    expect(row).toEqual(deliveryDisclosureMessage(source, [{ userId: 'human', messageIds: ['source'] }]))
  })
})
