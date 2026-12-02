import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const platformCredentials = { invalidate: vi.fn(), refresh: vi.fn(async () => {}) }
  const emdashBoot = Promise.withResolvers<void>()
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const { refresh: refreshPlatformCredentials,')
  const end = source.indexOf('// F33 渲染进程的协调器', start)
  const sessionReady = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const bootBinding = sessionReady.split('\n').find(line => line.trimStart() === 'watchPlatformCredentialsBoot(emdashBoot)')
  if (start < 0 || end < 0 || !bootBinding) throw new Error('Missing platform credential refresh wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}
    ;({ refreshPlatformCredentials, watchBoot: () => { ${bootBinding} } })
  `, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/desktop-platform-credentials.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createPlatformCredentialRefresh = runInNewContext(`${helperJs}\nexports.createPlatformCredentialRefresh`, {
    exports: {}, require: () => ({ platformCredentials }),
  })
  const host = runInNewContext(outputText, { createPlatformCredentialRefresh, emdashBoot: emdashBoot.promise }) as {
    refreshPlatformCredentials: () => void
    watchBoot: () => void
  }
  return { ...host, ...platformCredentials, emdashBoot }
}

describe('desktop platform credential refresh', () => {
  it('ignores an early call and waits for the backend before invalidating and refreshing', async () => {
    const f = setup()
    expect(f.refreshPlatformCredentials()).toBeUndefined()
    await Promise.resolve()
    expect(f.invalidate).not.toHaveBeenCalled()
    f.watchBoot()
    expect(f.refreshPlatformCredentials()).toBeUndefined()
    expect(f.refresh).not.toHaveBeenCalled()
    f.emdashBoot.resolve()
    await vi.waitFor(() => expect(f.refresh).toHaveBeenCalledTimes(1))
    expect(f.invalidate).toHaveBeenCalledTimes(1)
    expect(f.invalidate.mock.invocationCallOrder[0]).toBeLessThan(f.refresh.mock.invocationCallOrder[0])
  })

  it('refreshes after a failed boot and on a later account notification', async () => {
    const f = setup()
    f.watchBoot()
    f.refreshPlatformCredentials()
    f.emdashBoot.reject(new Error('backend boot failed'))
    await vi.waitFor(() => expect(f.refresh).toHaveBeenCalledTimes(1))
    f.refreshPlatformCredentials()
    await vi.waitFor(() => expect(f.refresh).toHaveBeenCalledTimes(2))
    expect(f.invalidate).toHaveBeenCalledTimes(2)
  })
})
