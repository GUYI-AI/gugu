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

  it('keeps whole characters at the error detail limit', () => {
    const detail = (text: string) => turnFailureDetail(deliveryDisclosureMessage({ ...source, reason: 'generic', detail: text }).content)
    const prefix = 'x'.repeat(1998)
    expect(detail(prefix + '😀')).toBe(prefix + '😀')
    expect(detail(prefix + '😀 tail')).toBe(prefix + '😀…')
    expect(detail(prefix + 'x😀')).toBe(prefix + 'x…')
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
    const row = deliveryDisclosureMessage({ ...source, addressed: [{ userId: 'human', messageIds: ['source'] }] })
    expect(row.reply_to_message_id).toBe('source')
    expect(row.to_user_ids).toEqual(['human'])
    expect(row.content).not.toContain('@')
    expect(deliveryDisclosureMessage({ ...source, addressed: [{ userId: 'human', messageIds: ['one', 'two'] }] })).not.toHaveProperty('reply_to_message_id')
    expect(deliveryDisclosureMessage({ ...source, addressed: [{ userId: 'a', messageIds: ['one'] }, { userId: 'b', messageIds: ['two'] }] })).not.toHaveProperty('reply_to_message_id')
    expect(deliveryDisclosureMessage(source)).not.toHaveProperty('to_user_ids')
    expect(deliveryDisclosureMessage(source)).not.toHaveProperty('reply_to_message_id')
  })

  const asked = (userId: string, messageId: string) => ({ ...source, addressed: [{ userId, messageIds: [messageId] }] })

  it('writes the row and reads nothing: the same person asking three times gets three answers, each quoting its question', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('', { status: 201 }))
    vi.stubGlobal('fetch', fetcher)
    for (const id of ['m1', 'm2', 'm3']) await postDeliveryDisclosureRow({ ...asked('human', id), key: id }, 'token')
    expect(fetcher.mock.calls.map(call => call[1]?.method)).toEqual(['POST', 'POST', 'POST'])
    expect(fetcher.mock.calls.map(call => JSON.parse(String(call[1]!.body))).map(row => [row.to_user_ids, row.reply_to_message_id]))
      .toEqual([[['human'], 'm1'], [['human'], 'm2'], [['human'], 'm3']])
  })
})
