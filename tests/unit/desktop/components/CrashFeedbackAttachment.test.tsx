// @vitest-environment jsdom
// The desktop's logs ride along with a crash report; when they cannot, its text is still sent, once.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { CrashFeedback } from '../../../../apps/desktop/src/components/CrashFeedback'

const f = vi.hoisted(() => ({ upload: vi.fn<() => Promise<{ error: null | { message: string } }>>(), insert: vi.fn(async () => ({ error: null })), collect: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  getCurrentAuthUserId: async () => 'fixture',
  dataClient: { storage: { from: () => ({ upload: f.upload, remove: async () => ({ error: null }) }) } },
  identityDb: { from: () => ({ insert: f.insert }) },
}))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: { kind: 'electron', collectFeedback: f.collect } }))
vi.mock('../../../../apps/desktop/src/lib/installationCapabilities', () => ({ useCapability: () => true }))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ capabilityOffered: async () => true }))
vi.mock('../../../../apps/desktop/src/lib/diagnostics/crashReport', () => ({ buildCrashReport: async () => ({ content: 'the text', appVersion: '9.9.9', diagnostics: { crash: 1 } }) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => { vi.useRealTimers(); f.upload.mockReset(); f.insert.mockClear(); f.collect.mockReset() })

const copy = { send: 'send', sending: 'sending', sent: 'sent', note: 'note', logsNote: 'logs too', offline: 'offline', failed: 'failed' }
async function press(wait: number) {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(<CrashFeedback crash={{ error: 1, componentStack: '', time: '', boundary: 'app', attempt: 0 }} userId="fixture" copy={copy} />))
  const note = host.querySelector('p')!.textContent
  await act(async () => host.querySelector('button')!.click())
  await act(async () => { await vi.advanceTimersByTimeAsync(wait) })
  const button = host.querySelector('button')!.textContent
  await act(async () => root.unmount())
  host.remove()
  return { note, button }
}
const bundle = { bundle: new Uint8Array([1]) }
const sentOnce = (row: Record<string, unknown>) => {
  expect(f.insert).toHaveBeenCalledTimes(1)
  expect(f.insert.mock.calls[0]).toMatchObject([row])
}

it('attaches the logs, redacted for keys only, and says so', async () => {
  vi.useFakeTimers()
  f.collect.mockResolvedValue(bundle)
  f.upload.mockResolvedValue({ error: null })
  expect(await press(0)).toEqual({ note: 'note logs too', button: 'sent' })
  expect(f.collect).toHaveBeenCalledWith({ keysOnly: true })
  sentOnce({ content: 'the text', screenshot_paths: [expect.stringContaining('diagnostics.json.gz')] })
})

it.each([
  ['is refused', () => f.upload.mockResolvedValue({ error: { message: 'too large' } }), 0],
  ['never ends', () => f.upload.mockReturnValue(new Promise(() => {})), 30_000],
])('sends the text alone when the upload %s', async (_name, arrange, wait) => {
  vi.useFakeTimers()
  f.collect.mockResolvedValue(bundle)
  arrange()
  expect((await press(wait)).button).toBe('sent')
  const why = expect.stringMatching(/^not attached, the upload failed: /)
  sentOnce({ content: expect.stringMatching(/^the text\nApp logs not attached, the upload failed: /), screenshot_paths: [], diagnostics: { crash: 1, app_logs: why } })
})

it.each([
  ['is refused', () => f.collect.mockRejectedValue(new Error('refused token=Qm4Zt9Lx2Vb7Kp3Nd8Rf')), 0, 'refused token=[REDACTED]'],
  ['never ends', () => f.collect.mockReturnValue(new Promise(() => {})), 15_000, 'no answer within 15000 ms'],
])('says why when gathering the logs %s', async (_name, arrange, wait, why) => {
  vi.useFakeTimers()
  arrange()
  expect((await press(wait)).button).toBe('sent')
  const line = `not attached, gathering failed: ${why}`
  sentOnce({ content: `the text\nApp logs ${line}`, screenshot_paths: [], diagnostics: { crash: 1, app_logs: line } })
})

it('says nothing about logs when there are none to attach', async () => {
  vi.useFakeTimers()
  f.collect.mockResolvedValue({ bundle: null })
  expect((await press(0)).button).toBe('sent')
  sentOnce({ screenshot_paths: [], diagnostics: { crash: 1 } })
  expect(f.insert.mock.calls[0]).toEqual([expect.objectContaining({ content: 'the text', diagnostics: { crash: 1 } })])
})
