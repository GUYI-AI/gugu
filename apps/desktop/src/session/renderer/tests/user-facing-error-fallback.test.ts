import { beforeEach, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n/runtime'
import { messageForUser } from '@/lib/userFacingError'

const warn = vi.hoisted(() => vi.fn())
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ warn }) }))
beforeEach(() => warn.mockClear())

it.each([
  ['en-US', 'Could not connect. Check your network and try again.'],
  ['zh-CN', '网络连接失败，请检查网络后重试'],
])('uses existing network guidance instead of the raw diagnostic: %s', async (locale, expected) => {
  await i18n.changeLanguage(locale)
  expect(messageForUser(new TypeError('Failed to fetch'), { fallback: 'operation failed', scope: 'test' })).toBe(expected)
  expect(warn).toHaveBeenCalledWith({ name: 'TypeError', message: 'Failed to fetch' }, 'operation failed')
})

it.each(['ECONNRESET', '23505', 'P0001', 'PGRST116'])('retains a stable name and %s without copying the original error', (code) => {
  const raw = 'SELECT fixture; request body: user text uuid=11111111-1111-4111-8111-111111111111 token=fixture'
  const error = Object.assign(new TypeError(raw), { code, details: raw, hint: raw })
  expect(messageForUser(error, { fallback: 'operation failed', scope: 'test' })).toBe('operation failed')
  expect(warn).toHaveBeenCalledExactlyOnceWith({ name: 'TypeError', code }, 'operation failed')
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/SELECT|user text|11111111|token=/)
})

it('rejects metadata that is not a stable error name or code', () => {
  const error = Object.assign(new Error('Opaque request content'), { name: 'FixtureAccessTokenError', code: 'ggwh_fixture' })
  expect(messageForUser(error, { fallback: 'operation failed', scope: 'test' })).toBe('operation failed')
  expect(warn).toHaveBeenCalledExactlyOnceWith({ name: 'Error' }, 'operation failed')
})

it('retains a native exception name without its dynamic message', () => {
  const error = new DOMException('private host fixture', 'AbortError')
  expect(messageForUser(error, { fallback: 'operation failed', scope: 'test' })).toBe('operation failed')
  expect(warn).toHaveBeenCalledExactlyOnceWith({ name: 'AbortError' }, 'operation failed')
})

it('keeps a known server reason actionable and the legacy diagnostic path intact', async () => {
  await i18n.changeLanguage('en-US')
  const reason = Object.assign(new Error('backend fixture'), { code: 'dm_friendship_required' })
  const prior = messageForUser(reason)
  expect(prior).toMatch(/friend/i)
  expect(messageForUser(reason, { fallback: 'operation failed', scope: 'test' })).toBe(prior)
  expect(messageForUser(new Error('local diagnostic'))).toBe('local diagnostic')
})

it.each([
  ['en-US', 'Could not connect. Check your network and try again.'],
  ['zh-CN', '网络连接失败，请检查网络后重试'],
])('recognizes wrapped and direct network failures without logging the endpoint: %s', async (locale, expected) => {
  await i18n.changeLanguage(locale)
  for (const kind of ['connect', 'proxy', 'proxy-auth', 'timeout', 'tls']) {
    const line = `egress ${kind}: fixture.invalid`
    const failure = new Error(`EgressError: ${line}`)
    expect(messageForUser(failure, { fallback: 'operation failed', scope: 'test' })).toBe(expected)
    expect(warn).toHaveBeenLastCalledWith({ name: 'EgressError', kind }, 'operation failed')
    expect(messageForUser(new Error(line))).toBe(expected)
  }
  expect(JSON.stringify(warn.mock.calls)).not.toContain('fixture.invalid')
})

it.each([
  ['en-US', 'The server did not accept this. Nothing was saved.'],
  ['zh-CN', '服务器没有接受这次提交，内容没有保存。'],
])('says a refused write in words, never the database rule (a failed send hover reads this path): %s', async (locale, expected) => {
  await i18n.changeLanguage(locale)
  const raw = 'new row for relation "messages" violates check constraint "messages_annotations_shape"'
  expect(messageForUser(raw)).toBe(expected)
  expect(messageForUser(new Error('duplicate key value violates unique constraint "messages_pkey"'))).not.toMatch(/constraint|messages_pkey/)
})
