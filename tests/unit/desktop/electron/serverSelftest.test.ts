import { ChildProcess } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signalProcessDescendantsSync } from '@gugu/session-core/acp/node'
import { spawnOwnedChild } from '@gugu/session-core/exec'
import { checkAccountBoot } from '../../../../apps/desktop/electron/server/server-selftest'

vi.mock(import('@gugu/session-core/acp/node'), async load => ({
  ...await load(),
  signalProcessDescendantsSync: vi.fn(),
}))
vi.mock(import('@gugu/session-core/exec'), async load => ({
  ...await load(),
  spawnOwnedChild: vi.fn(),
}))

const spawn = vi.mocked(spawnOwnedChild)
const signalDescendants = vi.mocked(signalProcessDescendantsSync)
const binary = path.join('test-fixture', 'bin', 'gugu-server')

function startBoot() {
  const child = Object.assign(new ChildProcess(), {
    pid: 12345,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  })
  const stop = vi.fn(async () => {
    if (child.exitCode === null) Object.assign(child, { exitCode: 143 })
  })
  spawn.mockReturnValueOnce({ child, stop, kill: vi.fn() })

  const startedAt = Date.now()
  const boot = checkAccountBoot(binary)
  const [command, args, options] = spawn.mock.calls[0]!
  expect(command).toBe(binary)
  expect(args[0]).toBe('run-account')
  const home = options.env!.GUGU_SERVER_HOME!
  const data = options.env!.GUGU_USER_DATA_DIR!
  expect(data).toBe(path.join(home, 'accounts', args[1]!, 'data'))
  expect(options.env!.GUGU_HOME).toBe(path.join(home, 'accounts', args[1]!, 'home'))

  const activity = (value: object) => writeFileSync(path.join(data, 'activity.json'), JSON.stringify(value))
  const publishReady = () => activity({ at: Date.now(), pid: child.pid, startedAt })
  return { child, stop, boot, home, startedAt, activity, publishReady }
}

describe('server account boot selftest', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
  })
  afterEach(() => vi.useRealTimers())

  it('waits for the spawned process heartbeat and cleans up the isolated account', async () => {
    const fixture = startBoot()
    fixture.activity({ at: Date.now(), pid: fixture.child.pid + 1, startedAt: fixture.startedAt })
    await vi.advanceTimersByTimeAsync(200)
    expect(fixture.stop).not.toHaveBeenCalled()

    fixture.publishReady()
    await vi.advanceTimersByTimeAsync(200)
    await expect(fixture.boot).resolves.toBeUndefined()
    expect(signalDescendants).toHaveBeenCalledExactlyOnceWith([fixture.child.pid], 'SIGKILL')
    expect(fixture.stop).toHaveBeenCalledExactlyOnceWith({ graceMs: 10_000 })
    expect(existsSync(fixture.home)).toBe(false)
  })

  it('rejects an old heartbeat without process identity and still cleans up', async () => {
    const fixture = startBoot()
    const rejection = expect(fixture.boot).rejects.toThrow('Target does not publish PID-bound boot readiness')
    fixture.activity({ at: Date.now() })
    await vi.advanceTimersByTimeAsync(200)
    await rejection
    expect(fixture.stop).toHaveBeenCalledTimes(1)
    expect(existsSync(fixture.home)).toBe(false)
  })

  it('reports an early exit without signaling the exited process', async () => {
    const fixture = startBoot()
    const rejection = expect(fixture.boot).rejects.toThrow('Account boot exited before serving (7)')
    Object.assign(fixture.child, { exitCode: 7 })
    fixture.child.emit('exit', 7, null)
    await rejection
    expect(signalDescendants).not.toHaveBeenCalled()
    expect(fixture.stop).toHaveBeenCalledTimes(1)
    expect(existsSync(fixture.home)).toBe(false)
  })

  it('reports an abnormal exit after a valid heartbeat', async () => {
    const fixture = startBoot()
    const rejection = expect(fixture.boot).rejects.toThrow('Account boot exited with code 1, signal null')
    fixture.stop.mockImplementationOnce(async () => { Object.assign(fixture.child, { exitCode: 1 }) })
    fixture.publishReady()
    await vi.advanceTimersByTimeAsync(200)
    await rejection
    expect(existsSync(fixture.home)).toBe(false)
  })
})
