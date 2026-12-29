import { describe, expect, it, vi, beforeEach } from 'vitest'
import { installServiceWith } from '../../../../apps/desktop/electron/server/server-service'

type InstallDeps = Parameters<typeof installServiceWith>[1]
type Running = NonNullable<ReturnType<InstallDeps['running']>>

function serviceFixture(overrides: Partial<InstallDeps> = {}) {
  let clock = 0
  return {
    mode: 'systemd', targetVersion: '2.0.0', running: vi.fn<InstallDeps['running']>(() => null),
    isAlive: vi.fn(() => false), isBusy: vi.fn(() => false),
    stop: vi.fn(), restart: vi.fn(), beforeReplace: vi.fn(),
    registerSystemd: vi.fn(), registerLaunchd: vi.fn(), registerCron: vi.fn(() => false), startDetached: vi.fn(),
    logHint: 'fixture log', user: 'fixture-user',
    sleep: vi.fn(async (ms: number) => { clock += ms }), now: () => clock,
    ...overrides,
  } satisfies InstallDeps
}

const current: Running = { pid: 20, version: '2.0.0', supervisedBy: 'systemd' }
const old: Running = { pid: 10, version: '1.0.0', supervisedBy: 'none' }

// These read the Chinese sentences; the language follows the shell (cli-text.ts).
beforeEach(() => { vi.stubEnv('LC_ALL', 'zh_CN.UTF-8') })

describe('service installation transitions', () => {
  it('waits for the account package on an already running managed supervisor', async () => {
    const out = vi.fn()
    const running = vi.fn(() => ({ ...current, managedCloud: true }))
    const accountsMatchPackage = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValue(true)
    const deps = serviceFixture({ running, accountsMatchPackage })
    await expect(installServiceWith(out, deps)).resolves.toBe(true)
    expect(deps.sleep).toHaveBeenCalledExactlyOnceWith(500)
    expect(accountsMatchPackage.mock.calls).toEqual([['2.0.0'], ['2.0.0'], ['2.0.0']])
    expect(deps.registerSystemd).not.toHaveBeenCalled()
    expect(deps.stop).not.toHaveBeenCalled()
    expect(out).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('进程 20'))
  })

  it('releases the previous process and lock before handing over to systemd', async () => {
    const steps: string[] = []
    const probe = vi.fn<InstallDeps['running']>()
      .mockReturnValueOnce(old)
      .mockReturnValueOnce(old)
      .mockReturnValueOnce(null)
      .mockReturnValue(current)
    const deps = serviceFixture({
      running: probe,
      isAlive: vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
      beforeReplace: (process) => { steps.push(`prepare:${process.pid}`) },
      stop: (pid) => { steps.push(`stop:${pid}`) },
      sleep: async () => { steps.push('wait') },
      registerSystemd: () => { steps.push('register') },
    })
    await expect(installServiceWith(vi.fn(), deps)).resolves.toBe(true)
    expect(steps).toEqual(['prepare:10', 'stop:10', 'wait', 'wait', 'register'])
    expect(probe).toHaveBeenCalledTimes(4)
  })

  it('leaves a busy account running when the controller requires idle', async () => {
    const out = vi.fn()
    const deps = serviceFixture({ running: () => old, isBusy: () => true, requireIdle: true })
    await expect(installServiceWith(out, deps)).resolves.toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
    expect(deps.beforeReplace).not.toHaveBeenCalled()
    expect(deps.registerSystemd).not.toHaveBeenCalled()
    expect(out).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('保留正在运行的版本'))
  })

  it('stops at the takeover deadline if the old process remains alive', async () => {
    let tick = 0
    const out = vi.fn()
    const deps = serviceFixture({ running: () => old, isAlive: () => true,
      now: () => tick++ === 0 ? 0 : 75_000,
    })
    await expect(installServiceWith(out, deps)).resolves.toBe(false)
    expect(deps.stop).toHaveBeenCalledExactlyOnceWith(old.pid)
    expect(deps.registerSystemd).not.toHaveBeenCalled()
    expect(deps.sleep).not.toHaveBeenCalled()
    expect(out).toHaveBeenLastCalledWith(expect.stringContaining('没有退出或释放锁'))
  })

  it('queues the fallback start behind the prior process and reports a missing crontab', async () => {
    const out = vi.fn()
    const steps: Array<string | number | undefined> = []
    const deps = serviceFixture({
      mode: 'fallback', running: vi.fn().mockReturnValueOnce(old).mockReturnValue({ ...current, supervisedBy: 'none' }),
      startDetached: (pid) => { steps.push('start', pid); return current.pid },
      stop: (pid) => { steps.push('stop', pid) },
    })
    await expect(installServiceWith(out, deps)).resolves.toBe(true)
    expect(deps.registerCron).toHaveBeenCalledOnce()
    expect(steps).toEqual(['start', old.pid, 'stop', old.pid])
    expect(out).toHaveBeenCalledWith(expect.stringContaining('没有可用的 crontab'))
  })
})
