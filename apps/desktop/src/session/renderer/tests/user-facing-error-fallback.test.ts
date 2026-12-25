import { beforeEach, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n/runtime'
import { messageForUser } from '@/lib/userFacingError'
import { besideRetry } from '@/session/renderer/lib/ui/read-failed-line'
import { failureText, safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { creationFailureCopy } from '@/session/renderer/features/sessions/session-input-failure-copy'
import { rawSessionFailure } from '@/session/renderer/features/sessions/stores/raw-session-failure'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'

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

// The browser's own words were shown as they are wherever a page had no fallback of its own to pass.
it.each([
  ['en-US', 'Could not connect. Check your network and try again.', 'Could not connect. Check your network'],
  ['zh-CN', '网络连接失败，请检查网络后重试', '网络连接失败，请检查网络'],
])('words a dead connection without a fallback, and without asking twice beside a retry: %s', async (locale, alone, beside) => {
  await i18n.changeLanguage(locale)
  for (const raw of ['Failed to fetch', 'Load failed']) {
    expect(messageForUser(new TypeError(raw))).toBe(alone)
    expect(besideRetry(messageForUser(new TypeError(raw)))).toBe(beside)
  }
})

// Every surface that says a failure in its own words goes through one of these: none of them names the service's address.
it.each([
  'egress connect: service.example', 'EgressError: egress timeout: service.example', 'attachments/upload: egress tls: service.example',
  "Error invoking remote method 'x': Error: egress proxy: service.example", 'TypeError: Failed to fetch',
])('says it could not connect, never the address: %s', async (raw) => {
  await i18n.changeLanguage('zh-CN')
  const said = '网络连接失败，请检查网络后重试'
  expect([safeFailureLine(raw), failureText(raw, translateSessionMessage), messageForUser(new Error(raw))]).toEqual([said, said, said])
})

it.each([
  ['zh-CN', '没连上网络，没发出去。联网后再发一次。', '网络连接失败，请检查网络后重试'],
  ['en-US', 'Not sent: no network connection. Send it again once you are connected.', 'Could not connect. Check your network and try again.'],
])('a new agent\'s first message says it was not sent only when no connection was made: %s', async (locale, notSent, offline) => {
  await i18n.changeLanguage(locale)
  const said = (raw: string) => creationFailureCopy(rawSessionFailure(new Error(raw)), translateSessionMessage)
  for (const kind of ['connect', 'proxy', 'proxy-auth', 'tls']) expect(said(`egress ${kind}: service.example`)).toBe(notSent)
  // The service may have received it and only the answer was lost.
  for (const raw of ['egress timeout: service.example', 'Failed to fetch']) expect(said(raw)).toBe(offline)
  expect(said('No space left')).toBe('No space left')
})

it.each([
  ['搜索失败，请重试。', '搜索失败'],
  ['服务器出错，请稍后重试。', '服务器出错'],
  ['请先登录该设备，然后重试。', '请先登录该设备'],
  ['文件已改动，请再试一次', '文件已改动'],
  ['正在重试', '正在重试'],
  ['上传失败，点按重试', '上传失败，点按重试'],
  ['Search failed. Try again.', 'Search failed'],
  ['Refresh the source and try again.', 'Refresh the source'],
  ['Refresh to try again.', 'Refresh to try again'],
  ['The disk is full.', 'The disk is full'],
])('drops only a request to retry at the end of a sentence: %s', (said, left) => {
  expect(besideRetry(said)).toBe(left)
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
