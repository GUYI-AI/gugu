import { afterEach, describe, expect, it, vi } from 'vitest'
import { deliveryDisclosureMessage, postDeliveryDisclosureRow } from '@gugu/core/local/agent/agentInboxReader'
import { turnFailureMarker } from '@gugu/core/shared/ui/systemNotice'
import { turnFailureDetail, turnFailureSummary } from '@gugu/core/shared/replyFailure'

vi.mock('@gugu/core/cloud/config', () => ({ getSupabaseUrl: () => 'https://failure.invalid', getSupabaseAnonKey: () => 'test-anon' }))
vi.mock('@gugu/core/shared/egress', async original => ({ ...await original<typeof import('@gugu/core/shared/egress')>(),
  egress: { fetch: (input: string | URL | Request, init?: RequestInit) => fetch(input, init), webSocket: vi.fn() },
}))
afterEach(() => vi.unstubAllGlobals())
const source = { agentUserId: 'agent', chatId: 'group', threadRootId: null, key: 'first', reason: 'network' as const, sourceMessageIds: ['source'] }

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

  it('quotes every single source, including an unaddressed one, without exposing a mention', async () => {
    const post = vi.fn<typeof fetch>(async () => new Response('', { status: 201 }))
    vi.stubGlobal('fetch', post)
    await postDeliveryDisclosureRow(source, 'token')
    expect(post).toHaveBeenCalledOnce()
    const row = JSON.parse(String(post.mock.calls[0]![1]!.body))
    expect(row.reply_to_message_id).toBe('source')
    expect(row.to_user_ids).toBeUndefined()
    expect(row.content).not.toContain('@')
    expect(deliveryDisclosureMessage({ ...source, sourceMessageIds: ['one', 'two'] })).not.toHaveProperty('reply_to_message_id')
  })

  it('notifies only the first persisted incident, across a host-module restart; its successful reply opens the next incident', async () => {
    let latest: Record<string, unknown> | null = null
    const written: Array<Record<string, unknown>> = []
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (raw, options) => {
      if (options?.method !== 'POST') {
        const query = new URL(String(raw)).searchParams
        expect(query.get('sender_user_id')).toBe('eq.agent')
        expect(query.get('thread_root_id')).toBe('is.null')
        expect(query.get('order')).toBe('seq.desc')
        return Response.json(latest ? [latest] : [])
      }
      const row = JSON.parse(String(options.body)); written.push(row); latest = row
      return new Response('', { status: 201 })
    }))
    const addressed = { ...source, notifyUserIds: ['human'] }
    await postDeliveryDisclosureRow(addressed, 'token')
    expect(written[0]!.to_user_ids).toEqual(['human'])
    vi.resetModules()
    const restarted = await import('@gugu/core/local/agent/agentInboxReader')
    await restarted.postDeliveryDisclosureRow({ ...addressed, key: 'second' }, 'token')
    expect(written[1]!.to_user_ids).toBeUndefined()
    latest = { id: 'reply', content_type: 'text', sender_user_id: 'agent', client_message_id: 'reply' }
    await restarted.postDeliveryDisclosureRow({ ...addressed, key: 'third' }, 'token')
    expect(written[2]!.to_user_ids).toEqual(['human'])
    expect(written.every(row => row.reply_to_message_id === 'source')).toBe(true)
  })

  it('does not notify when the original incident started with an unaddressed source', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_raw, options) => options?.method === 'POST'
      ? new Response('', { status: 201 })
      : Response.json([{ id: 'existing', content_type: 'system', sender_user_id: 'agent', client_message_id: turnFailureMarker('existing', 'rateLimited') }])))
    await postDeliveryDisclosureRow({ ...source, notifyUserIds: ['human'] }, 'token')
    const post = vi.mocked(fetch).mock.calls.find(call => call[1]?.method === 'POST')!
    expect(JSON.parse(String(post[1]!.body)).to_user_ids).toBeUndefined()
  })

  it.each([403, 500])('still writes the failure without recipients when the incident read returns HTTP %s', async status => {
    const fetcher = vi.fn<typeof fetch>(async (_raw, options) => new Response('', {
      status: options?.method === 'POST' ? 201 : status,
    }))
    vi.stubGlobal('fetch', fetcher)
    await postDeliveryDisclosureRow({ ...source, notifyUserIds: ['human'] }, 'token')
    expect(fetcher).toHaveBeenCalledTimes(2)
    const post = fetcher.mock.calls[1]!
    expect(post[1]?.method).toBe('POST')
    const row = JSON.parse(String(post[1]!.body))
    expect(row).toEqual(deliveryDisclosureMessage(source))
    expect(row.to_user_ids).toBeUndefined()
    expect(row.reply_to_message_id).toBe('source')
  })
})
