import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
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

  // Review (round 5): the renewal being written (`.next`) goes before the sign-in itself — removed the other way round, a
  // crash in between leaves a renewal that the next start takes as the account still signed in.
  it('removes the renewal in flight before the sign-in', () => {
    const removed: string[] = []
    const removeStoredSession = sliceFunction<(dataDir: string) => void>('server/server-layout.ts', 'removeStoredSession', {
      removeStoredFile: (file: string) => { removed.push(file) }, path, SESSION_FILE: 'session.json',
    })
    removeStoredSession('/data')
    expect(removed).toEqual(['/data/session.json.next', '/data/session.json'])
  })
})

describe('an account file that cannot be read is not an absent one', () => {
  // Review (round 5): only ENOENT says absent; ENOTDIR (and EACCES) are thrown, never read as signed out or removed.
  it('says absent and removes nothing only for ENOENT', async () => {
    const { removeStoredFile, storedPathPresent } = await import('../../../../apps/desktop/electron/foundation/server/stored-path')
    const root = mkdtempSync(path.join(process.env.GUGU_TEST_TMP ?? tmpdir(), 'stored-path-'))
    try {
      writeFileSync(path.join(root, 'file'), '')
      expect(storedPathPresent(path.join(root, 'missing'))).toBe(false)
      expect(() => removeStoredFile(path.join(root, 'missing'))).not.toThrow()
      expect(() => storedPathPresent(path.join(root, 'file', 'session.json'))).toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
      expect(() => removeStoredFile(path.join(root, 'file', 'session.json'))).toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
    } finally { rmSync(root, { recursive: true }) }
  })
})
