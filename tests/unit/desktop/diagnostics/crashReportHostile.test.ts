// @vitest-environment jsdom
// Whatever was thrown, and whatever the device does, the report is built.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildCrashReport } from '../../../../apps/desktop/src/lib/diagnostics/crashReport'

const device = vi.hoisted(() => ({ getInfo: vi.fn<() => Promise<unknown>>() }))
vi.mock('@capacitor/device', () => ({ Device: device }))
vi.mock('@capacitor/core', async (original) => {
  const actual = await original<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: () => true, getPlatform: () => 'android' } }
})
vi.mock('../../../../apps/desktop/src/lib/appVersion', () => ({ appVersion: { fetch: async () => '9.9.9' } }))
// The signed-in session's storage is a native plugin of its own, which nothing here reads.
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ dataClient: {}, identityDb: {} }))
afterEach(() => { vi.useRealTimers(); device.getInfo.mockReset() })

const build = (error: unknown) => buildCrashReport({ error, componentStack: '', time: '2026-01-01T00:00:00Z', boundary: 'app', attempt: 0 })
type Full = { error: { name: string; message: string[]; stack: string[]; fields: string[] }; device: { native: unknown } }
const full = (report: Awaited<ReturnType<typeof build>>) => report.diagnostics.crash as Full

describe('a hostile crash', () => {
  it('survives getters that throw, and keeps the rest of the error', async () => {
    device.getInfo.mockResolvedValue({ model: 'fixture' })
    const error = new Error('outer')
    Object.defineProperty(error, 'broken', { enumerable: true, get: () => { throw new Error('getter refused') } })
    Object.defineProperty(error, 'cause', { get: () => { throw new Error('cause refused') } })
    Object.assign(error, { code: 'E_FIXTURE', size: 10n })
    const report = full(await build(error))
    expect(report.error.message).toEqual(['outer'])
    expect(report.error.fields.join('')).toContain('[unreadable: getter refused]')
    expect(report.error.fields.join('')).toContain('E_FIXTURE')
  })

  it('writes out a thrown plain object, cycles included', async () => {
    device.getInfo.mockResolvedValue({ model: 'fixture' })
    const thrown: Record<string, unknown> = { code: 'E_PLAIN', detail: { reason: 'quota' } }
    thrown.self = thrown
    const report = await build(thrown)
    const text = full(report).error.message.join('')
    for (const part of ['E_PLAIN', 'quota', '[circular]']) expect(text).toContain(part)
    expect(report.content).not.toContain('[object Object]')
  })

  it('goes on without a part that never answers', async () => {
    vi.useFakeTimers()
    device.getInfo.mockReturnValue(new Promise(() => {}))
    const pending = build(new Error('boom'))
    await vi.advanceTimersByTimeAsync(3000)
    expect(full(await pending).device.native).toEqual({ unavailable: 'no answer within 3000 ms' })
  })

  it('goes on in a native package built without the device plugin', async () => {
    device.getInfo.mockRejectedValue(new Error('"Device" plugin is not implemented on android'))
    const report = await build(new Error('boom'))
    expect(full(report).device.native).toEqual({ unavailable: '"Device" plugin is not implemented on android' })
    expect(report.content).toContain('Device: Mozilla/5.0')
  })
})
