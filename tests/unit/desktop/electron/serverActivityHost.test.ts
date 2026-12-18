import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { launcherFact } from '../../../../apps/desktop/shared/launcher-facts'
import type { createServerActivityHost } from '../../../../apps/desktop/electron/server/activity-host'

afterEach(() => { vi.unstubAllEnvs() })

function installForTest() {
  vi.stubEnv('GUGU_TASK_HOST_VERSION', 'fixture-version')
  const reportWrite = vi.fn<(path: string, content: string) => void>()
  const unsubscribe = vi.fn()
  const onAuthorizationActivityChange = vi.fn<(_report: () => void) => () => void>(() => unsubscribe)
  const markServerReady = vi.fn()
  const ownsHomeLock = vi.fn(() => true)
  const stopOnLostLock = vi.fn()
  const stopping = vi.fn(() => false)
  const warn = vi.fn()
  const setInterval = vi.fn<(_report: () => void, _ms: number) => { unref: () => void }>(() => ({ unref: vi.fn() }))
  const clearInterval = vi.fn()
  const process = { pid: 123, env: { GUGU_SERVER_HOME: '/server' }, exit: vi.fn() }
  const loadEmdashBridge = () => ({
    sessionpageVersionSwitchActivity: () => ({ busy: true, busyAgents: 2 }),
    sessionpageBootFailures: () => [{ operation: 'status-sweep', taskId: '', message: 'fixture failure' }],
    onSessionpageAuthorizationActivityChange: onAuthorizationActivityChange,
  })
  const source = readFileSync(new URL('../../../../apps/desktop/electron/server/activity-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const imports: Record<string, unknown> = {
    'node:fs': { writeFileSync: reportWrite },
    '../lib/logger': { createLogger: () => ({ warn }) },
    '../process-exit': { stopOnLostLock },
    './server-exit': { isSingleServerRun: () => true, EXIT_CONFIG: 78 },
    // The real reader: the version is in this process's env, as the server launcher puts it there.
    '../../shared/launcher-facts': { launcherFact },
  }
  const exports = {} as { createServerActivityHost: typeof createServerActivityHost }
  runInNewContext(outputText, {
    exports,
    require: (id: string) => imports[id],
    process,
    setInterval,
    clearInterval,
  })
  const controls = exports.createServerActivityHost({
    activityFile: join('/fixture-user-data', 'activity.json'),
    loadEmdashBridge,
    stopping,
    reap: vi.fn(),
    markServerReady,
    ownsHomeLock,
  })
  controls.start()
  return { controls, reportWrite, onAuthorizationActivityChange, markServerReady, stopOnLostLock, stopping, setInterval, clearInterval, unsubscribe, warn }
}

describe('server activity heartbeat', () => {
  it('publishes the initial and authorization-triggered heartbeat and resumes after the updater stops it', () => {
    const host = installForTest()
    expect(host.setInterval).toHaveBeenCalledWith(expect.any(Function), 10_000)
    expect(host.setInterval.mock.results[0].value.unref).toHaveBeenCalledOnce()
    expect(host.markServerReady).toHaveBeenCalledWith('/server')
    expect(host.stopOnLostLock).toHaveBeenCalledOnce()
    expect(host.reportWrite).toHaveBeenCalledOnce()
    const [path, json] = host.reportWrite.mock.calls[0]
    expect(path).toBe(join('/fixture-user-data', 'activity.json'))
    expect(JSON.parse(json)).toEqual({
      busy: true, busyAgents: 2, pid: 123, version: 'fixture-version', at: expect.any(Number), startedAt: expect.any(Number),
      bootFailures: [{ operation: 'status-sweep', taskId: '', message: 'fixture failure' }],
    })
    const onAuthorization = host.onAuthorizationActivityChange.mock.calls[0][0]
    onAuthorization()
    expect(host.reportWrite).toHaveBeenCalledTimes(2)
    host.controls.start()
    expect(host.setInterval).toHaveBeenCalledOnce()
    host.controls.stop()
    expect(host.clearInterval).toHaveBeenCalledWith(host.setInterval.mock.results[0].value)
    expect(host.unsubscribe).toHaveBeenCalledOnce()
    onAuthorization()
    expect(host.reportWrite).toHaveBeenCalledTimes(2)
    host.controls.start()
    expect(host.setInterval).toHaveBeenCalledTimes(2)
    expect(host.reportWrite).toHaveBeenCalledTimes(3)
    expect(JSON.parse(host.reportWrite.mock.calls[2][1]).startedAt).toBe(JSON.parse(json).startedAt)
  })

  it('logs failed writes and does not report while the process is stopping', () => {
    const host = installForTest()
    const [tick] = host.setInterval.mock.calls[0]
    const error = new Error('fixture full disk')
    host.reportWrite.mockImplementationOnce(() => { throw error })
    tick()
    expect(host.warn).toHaveBeenCalledWith({ err: error }, '忙闲写不进去')
    expect(host.markServerReady).toHaveBeenCalledOnce()
    host.stopping.mockReturnValue(true)
    tick()
    expect(host.reportWrite).toHaveBeenCalledTimes(2)
    expect(host.stopOnLostLock).toHaveBeenCalledTimes(2)
  })
})
