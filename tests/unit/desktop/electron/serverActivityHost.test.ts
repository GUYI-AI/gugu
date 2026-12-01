import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

async function installForTest() {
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
  const controls = { start: () => {}, stop: () => {} }
  const process = { pid: 123, env: { GUGU_SERVER_HOME: '/server', GUGU_TASK_HOST_VERSION: 'fixture-version' }, exit: vi.fn() }
  const loadEmdashBridge = () => ({
    sessionpageVersionSwitchActivity: () => ({ busy: true, busyAgents: 2 }),
    sessionpageBootFailures: () => [{ operation: 'status-sweep', taskId: '', message: 'fixture failure' }],
    onSessionpageAuthorizationActivityChange: onAuthorizationActivityChange,
  })
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf("const activityFile = join(app.getPath('userData'), 'activity.json')")
  const end = source.indexOf('    startServerActivity()\n    return', start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  const { outputText } = ts.transpileModule(`async function startHost() {
    let startServerActivity, stopServerActivity;
    ${source.slice(start, end)}
    controls.start = startServerActivity;
    controls.stop = stopServerActivity;
    startServerActivity();
  }`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  await runInNewContext(`${outputText}\nstartHost()`, {
    join,
    app: { getPath: () => '/fixture-user-data' },
    require: () => ({ markServerReady, ownsHomeLock }),
    signalExit: { stopping },
    stopOnLostLock,
    loadEmdashBridge,
    isSingleServerRun: () => true,
    killEnginesOnCrash: vi.fn(),
    createLogger: () => ({ warn }),
    EXIT_CONFIG: 78,
    process,
    writeFileSync: reportWrite,
    controls,
    setInterval,
    clearInterval,
  })
  return { controls, reportWrite, onAuthorizationActivityChange, markServerReady, stopOnLostLock, stopping, setInterval, clearInterval, unsubscribe, warn }
}

describe('server activity heartbeat', () => {
  it('publishes the initial and authorization-triggered heartbeat and resumes after the updater stops it', async () => {
    const host = await installForTest()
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

  it('logs failed writes and does not report while the process is stopping', async () => {
    const host = await installForTest()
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
