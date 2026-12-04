import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMainRendererResponsivenessLog } from '../../../../apps/desktop/electron/renderer-crash-recovery'

afterEach(() => vi.useRealTimers())

function rig(collectCallStack: () => Promise<string | void>) {
  vi.useFakeTimers()
  let quitting = false
  let processId = 42
  const warn = vi.fn()
  const monitor = createMainRendererResponsivenessLog({
    now: () => Date.now(), rendererPid: () => processId, gpuProcess: () => null,
    isQuitting: () => quitting, stackFrame: () => ({ processId, collectJavaScriptCallStack: collectCallStack }),
    log: { warn, info: vi.fn() },
  })
  return { monitor, warn, changeProcess: (id: number) => { processId = id }, quit: () => { quitting = true; monitor.stop() } }
}

describe('unresponsive main renderer stack collection', () => {
  it('captures immediately and every five seconds until responsive', async () => {
    const collect = vi.fn(async () => 'at stalledImageHandler (app.js:12:4)')
    const r = rig(collect)
    r.monitor.onUnresponsive()
    r.monitor.onUnresponsive()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(collect).toHaveBeenCalledTimes(3)
    expect(r.warn.mock.calls.filter(([fields]) => fields.status === 'captured')).toHaveLength(3)
    expect(r.warn).toHaveBeenCalledWith(expect.objectContaining({ rendererPid: 42, callStack: expect.stringContaining('stalledImageHandler') }), '主窗口渲染进程调用栈')
    r.monitor.onResponsive()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(collect).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps one uncancellable request in flight and drops a reply after exit', async () => {
    let resolve!: (stack: string) => void
    const collect = vi.fn(() => new Promise<string>(done => { resolve = done }))
    const r = rig(collect)
    r.monitor.onUnresponsive()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(collect).toHaveBeenCalledTimes(1)
    expect(r.warn.mock.calls.filter(([fields]) => fields.status === 'pending')).toHaveLength(1)
    r.quit()
    resolve('late stack')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(collect).toHaveBeenCalledTimes(1)
    expect(r.warn.mock.calls.some(([fields]) => fields.callStack === 'late stack')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    r.monitor.onUnresponsive()
    expect(collect).toHaveBeenCalledTimes(1)
  })

  it('records unavailable or failed samples and retries without reloading the page', async () => {
    const collect = vi.fn<() => Promise<string | void>>()
      .mockRejectedValueOnce(new Error('frame detached')).mockResolvedValueOnce(undefined).mockResolvedValue('stack')
    const r = rig(collect)
    r.monitor.onUnresponsive()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(r.warn.mock.calls.flatMap(([fields]) => fields.status ?? [])).toEqual(['failed', 'unavailable', 'captured'])
    r.monitor.stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(collect).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('collects from a new process while the old request is still pending', async () => {
    let resolveOld!: (stack: string) => void
    let resolveNew!: (stack: string) => void
    const collect = vi.fn<() => Promise<string | void>>()
      .mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveNew = resolve }))
    const r = rig(collect)
    r.monitor.onUnresponsive()
    await vi.advanceTimersByTimeAsync(5_000)
    r.monitor.stop()
    r.changeProcess(43)
    r.monitor.onUnresponsive()
    expect(collect).toHaveBeenCalledTimes(2)
    resolveOld('late stack from old process')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(collect).toHaveBeenCalledTimes(2)
    expect(r.warn).toHaveBeenCalledWith(expect.objectContaining({ status: 'pending', rendererPid: 43 }), expect.any(String))
    resolveNew('stack from new process')
    await vi.advanceTimersByTimeAsync(0)
    expect(r.warn.mock.calls.flatMap(([fields]) => fields.callStack ?? [])).toEqual(['stack from new process'])
    r.monitor.stop()
  })

  it('releases a crashed process slot even if its native promise never settles', async () => {
    const collect = vi.fn<() => Promise<string | void>>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce('replacement stack')
    const r = rig(collect)
    r.monitor.onUnresponsive()
    r.monitor.onProcessGone()
    r.monitor.onUnresponsive()
    await vi.advanceTimersByTimeAsync(0)
    expect(collect).toHaveBeenCalledTimes(2)
    expect(r.warn.mock.calls.flatMap(([fields]) => fields.callStack ?? [])).toEqual(['replacement stack'])
    r.monitor.stop()
  })

  it('reports Chromium’s document opt-in message as unavailable', async () => {
    const r = rig(async () => 'Website owner has not opted in for JS call stacks in crash reports.')
    r.monitor.onUnresponsive()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.warn.mock.calls.flatMap(([fields]) => fields.status ?? [])).toEqual(['unavailable'])
    expect(r.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: 'document-policy' }), expect.any(String))
    expect(r.warn.mock.calls.some(([fields]) => 'callStack' in fields)).toBe(false)
    r.monitor.stop()
  })
})
