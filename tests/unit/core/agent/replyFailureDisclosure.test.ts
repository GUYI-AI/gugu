import { afterEach, describe, expect, it, vi } from 'vitest'
import { deliveryDisclosureMessage, postDeliveryDisclosureRow } from '@gugu/core/local/agent/agentInboxReader'
import { replyFailureResetLine, turnFailureError } from '@gugu/core/shared/replyFailure'

vi.mock('@gugu/core/cloud/config', () => ({ getSupabaseUrl: () => 'https://failure.invalid', getSupabaseAnonKey: () => 'test-anon' }))
vi.mock('@gugu/core/shared/egress', async original => ({ ...await original<typeof import('@gugu/core/shared/egress')>(),
  egress: { fetch: (input: string | URL | Request, init?: RequestInit) => fetch(input, init), webSocket: vi.fn() },
}))
afterEach(() => vi.unstubAllGlobals())
const source = { agentUserId: 'agent', chatId: 'group', key: 'first', reason: 'network' as const }

describe('persisted group failure disclosure', () => {
  it('an unclassified failure says its raw error, as written; without one, and for a classified reason, the fixed text', () => {
    const raw = 'Missing environment variable: ikun\n  at /home/me/.codex/config.toml'
    expect(deliveryDisclosureMessage({ ...source, reason: 'generic', error: raw }).content).toBe(raw)
    expect(deliveryDisclosureMessage({ ...source, reason: 'generic' }).content).toBe('This reply could not be completed. Please try again later.')
    expect(deliveryDisclosureMessage({ ...source, error: 'ECONNRESET socket hang up' }).content).toBe('The connection to the model service was interrupted; this reply could not be completed.')
  })

  it('a delivery the host refused says the refusal as written', () => {
    const raw = 'session input rejected: prompt queue is full'
    expect(deliveryDisclosureMessage({ ...source, reason: 'deliveryRejected', error: raw }).content).toBe(raw)
  })

  it('a quota failure says its fixed text with the reset time its error names', () => {
    const raw = '{"type":"error","error":{"rateLimitType":"five_hour","resetsAt":"2026-12-17T12:00:00Z"}}'
    expect(deliveryDisclosureMessage({ ...source, reason: 'fiveHourQuota', error: raw }).content)
      .toBe(`5-hour usage limit reached for this model account. Switch models or wait for the limit to reset.${replyFailureResetLine(Date.parse('2026-12-17T12:00:00Z'))}`)
  })

  it('the error gate keeps whole characters at its limit', () => {
    const prefix = 'x'.repeat(1998)
    expect(turnFailureError(prefix + '😀')).toBe(prefix + '😀')
    expect(turnFailureError(prefix + '😀 tail')).toBe(prefix + '😀…')
    expect(turnFailureError(prefix + 'x😀')).toBe(prefix + 'x…')
    expect(turnFailureError('  \n ')).toBeUndefined()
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
