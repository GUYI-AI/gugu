// @vitest-environment jsdom
// A crash report takes out keys and tokens and nothing else, the same way in its text and in the desktop's attached logs.
// Every value here is made up.
import { describe, expect, it, vi } from 'vitest'
import { redactReport } from '../../../../packages/session-shared/src/logger/redact'
import { buildCrashReport } from '../../../../apps/desktop/src/lib/diagnostics/crashReport'
import { installErrorRingBuffer } from '../../../../apps/desktop/src/lib/diagnostics/errorRingBuffer'

vi.mock('electron', () => ({ ipcMain: { handle: () => {}, on: () => {} } }))
vi.mock('../../../../apps/desktop/src/lib/appVersion', () => ({ appVersion: { fetch: async () => '9.9.9' } }))

const V = 'Qm4Zt9Lx2Vb7Kp3Nd8Rf'
const leaks = [
  `request sent with bearer ${V}`,
  `proxy answered to Basic ${V}==`,
  `sessionToken=${V}`,
  `"sessionToken":"${V}"`,
  `GET https://bucket.example.invalid/o?X-Amz-Signature=${V}&part=2`,
  `open http://127.0.0.1:5173/#sessionHost=ws%3A%2F%2F127.0.0.1&sessionHostToken=${V}`,
  `Authorization: Token ${V}`,
  `postgres://fixture:${V}@db.example.invalid/x`,
  `apiKey: '${V}'`,
  `EXAMPLE_ROLE_KEY=${V}`,
  `"EXAMPLE_ROLE_KEY":"${V}"`,
]
const kept = [
  'GET /callback?access_token=X&page=2&tab=chats',
  'connect 203.0.113.7:443 refused for fixture@example.invalid in /Users/fixture/notes.md',
  'Basic authentication failed; bearer credentials missing',
  'at useSessionToken (gugu-app://app/assets/secret-AbC123.js:1:200)',
  "TypeError: Cannot read property 'token' of undefined",
  'cache_key=chats primary_key: id',
]

describe('report redaction', () => {
  it('removes every shape of key and token', () => {
    for (const line of leaks) expect(redactReport(line), line).not.toContain(V)
  })

  it('leaves everything else, including the parameters after a redacted one', () => {
    expect(redactReport(kept[0]!)).toBe('GET /callback?access_token=[REDACTED]&page=2&tab=chats')
    for (const line of kept.slice(1)) expect(redactReport(line)).toBe(line)
    expect(redactReport(redactReport(leaks[4]!))).toBe('GET https://bucket.example.invalid/o?X-Amz-Signature=[REDACTED]&part=2')
  })

  it('applies to the report text, the thrown fields and the earlier errors', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    installErrorRingBuffer()
    for (const line of [...leaks, ...kept]) console.error(line)
    const error = Object.assign(new Error([...leaks, ...kept].join('\n')), { sessionToken: V, env: { EXAMPLE_ROLE_KEY: V }, request: { headers: { cookie: V } } })
    const text = JSON.stringify(await buildCrashReport({ error, componentStack: '', time: '2026-01-01T00:00:00Z', boundary: 'app', attempt: 0 }))
    quiet.mockRestore()
    expect(text).not.toContain(V)
    for (const part of ['&page=2&tab=chats', '203.0.113.7', 'fixture@example.invalid', '/Users/fixture/notes.md']) expect(text).toContain(part)
  })
})
