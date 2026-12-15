import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

/** One top-level function of a source file, transpiled, run with the given globals. */
function sliceFunction<T>(file: string, name: string, globals: Record<string, unknown>): T {
  const source = readFileSync(new URL(`../../../../apps/desktop/electron/${file}`, import.meta.url), 'utf8')
  const start = source.search(new RegExp(`(async )?function ${name}\\(`))
  const end = source.indexOf('\n}\n', start)
  if (start < 0 || end < 0) throw new Error(`Missing ${name} in ${file}`)
  const { outputText } = ts.transpileModule(`${source.slice(start, end + 2)}\n;${name}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  return runInNewContext(outputText, globals) as T
}

describe('stop order', () => {
  // Review (round 4): quitting goes on only once every stop has settled — the account processes are stopped even when
  // another part of the shutdown fails at once — and then reports what failed.
  it('waits for the account processes to stop before reporting a failed desktop shutdown', async () => {
    const accountsStopped = Promise.withResolvers<void>()
    const failed = new Error('desktop shutdown failed')
    const stopDesktopOwnedResources = sliceFunction<() => Promise<void>>('main.ts', 'stopDesktopOwnedResources', {
      accountProcessHost: { stopAll: () => accountsStopped.promise },
      runDesktopOwnedShutdown: () => Promise.reject(failed),
      projectionDeviceRuntime: {}, reportShutdownPhase: {}, setLocalSessionActionDispatcher: {}, state: {},
      deviceActionsRuntimeInstance: {}, serverTunnelHost: { currentEndpoint: {} }, AggregateError,
    })
    let settled = false
    const stopping = stopDesktopOwnedResources().finally(() => { settled = true })
    stopping.catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(settled).toBe(false)
    accountsStopped.resolve()
    await expect(stopping).rejects.toBe(failed)
  })

  // Review (round 4): `gugu-server logout` stops the account's server first, then removes its sign-in: a server still
  // running cannot write a renewed sign-in back.
  it('stops the running server before it removes the sign-in', async () => {
    const order: string[] = []
    const logout = sliceFunction<(args: string[]) => Promise<void>>('server-entry.ts', 'logoutServerAccount', {
      readServerAccount: () => ({ signedIn: true, email: 'a@example.test', userId: 'a', dataDir: '/data' }),
      lockHolder: () => 4242,
      process: { platform: 'linux', kill: vi.fn(() => { order.push('stop') }), exit: vi.fn() },
      waitForPidExit: vi.fn(async () => { order.push('stopped'); return true }),
      stopServerProcess: vi.fn(),
      removeStoredSession: vi.fn(() => { order.push('remove sign-in') }),
      writeSignedOutMark: vi.fn(() => { order.push('mark') }),
      printAndExit: vi.fn(), out: vi.fn(),
    })
    await logout([])
    expect(order).toEqual(['stop', 'stopped', 'remove sign-in', 'mark'])
  })
})
