import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Sleep = { since: number; until: number; source: 'native-power' | 'fc-confirmed' }

function setup() {
  const recordConfirmedDeviceSleep = vi.fn((_sleep: Sleep) => {})
  const loadEmdashBridge = vi.fn<() => { recordConfirmedDeviceSleep: typeof recordConfirmedDeviceSleep } | null>(
    () => ({ recordConfirmedDeviceSleep }),
  )
  const error = vi.fn()
  const createLogger = vi.fn(() => ({ error }))
  const globals = { loadEmdashBridge, createLogger }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const recordDeviceSleep =')
  const end = source.indexOf('function runLocalSessionAction(', start)
  if (start < 0 || end < 0) throw new Error('Missing host sleep record wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\nrecordDeviceSleep`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/server/account-resume-wiring.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createDesktopSleepRecorder = runInNewContext(`${helperJs}\nexports.createDesktopSleepRecorder`, {
    exports: {}, require: () => globals,
  })
  const recordDeviceSleep = runInNewContext(outputText, { ...globals, createDesktopSleepRecorder }) as (sleep: Sleep) => void
  return { ...globals, recordDeviceSleep, recordConfirmedDeviceSleep, error }
}

describe('desktop sleep logging', () => {
  it('looks up a current bridge on each native or confirmed sleep record', () => {
    const f = setup()
    const native = { since: 1, until: 2, source: 'native-power' } as const
    const confirmed = { since: 3, until: 4, source: 'fc-confirmed' } as const
    f.loadEmdashBridge.mockReturnValueOnce(null)
    f.recordDeviceSleep(native)
    expect(f.recordConfirmedDeviceSleep).not.toHaveBeenCalled()
    f.recordDeviceSleep(confirmed)
    expect(f.recordConfirmedDeviceSleep).toHaveBeenCalledExactlyOnceWith(confirmed)
    expect(f.error).not.toHaveBeenCalled()
  })

  it('reports a bridge failure without rejecting the caller’s resume path', () => {
    const f = setup()
    const failure = new Error('sleep record failed')
    f.recordConfirmedDeviceSleep.mockImplementationOnce(() => { throw failure })
    expect(() => f.recordDeviceSleep({ since: 1, until: 2, source: 'native-power' })).not.toThrow()
    expect(f.createLogger).toHaveBeenCalledExactlyOnceWith('host-resume')
    expect(f.error).toHaveBeenCalledExactlyOnceWith({ error: failure }, 'confirmed sleep could not be recorded')
  })
})
