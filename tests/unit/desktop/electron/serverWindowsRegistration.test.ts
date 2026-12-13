import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { installService } from '../../../../apps/desktop/electron/server/server-service'

const task = vi.hoisted(() => ({ registered: false, version: '' }))
vi.mock('@gugu/core/local/childProcess', async original => ({
  ...await original<typeof import('@gugu/core/local/childProcess')>(),
  windowsSystemProgram: () => 'powershell.exe',
  execFileSync: (_shell: string, args: string[]) => {
    expect(args.at(-1)).toBe('Install')
    task.registered = true
  },
}))
vi.mock('../../../../apps/desktop/electron/server/server-startup', () => ({
  homeLockHolder: () => task.registered ? 42 : null,
}))
vi.mock('../../../../apps/desktop/electron/server/server-layout', () => ({
  readServerAccount: () => ({ signedIn: true, dataDir: 'account' }),
}))
vi.mock('../../../../apps/desktop/electron/server/server-account-runtime', () => ({
  readAccountRuntime: () => ({ pid: 42, version: task.version }),
}))

it('waits for a slow signed-in Windows account after the startup task has launched', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'windows-task-'))
  fs.mkdirSync(path.join(root, 'data'))
  fs.writeFileSync(path.join(root, 'data', 'supervisor-health.json'), JSON.stringify({
    pid: 42, supervised: true, version: '2.0.0',
  }))
  vi.useFakeTimers()
  vi.stubEnv('GUGU_SERVER_HOME', root)
  vi.stubEnv('GUGU_TASK_HOST_VERSION', '2.0.0')
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  try {
    const out = vi.fn()
    const installed = installService(out)
    expect(task.registered).toBe(true)
    task.version = '1.0.0'
    await vi.advanceTimersByTimeAsync(104_000)
    expect(out).not.toHaveBeenCalled()
    task.version = '2.0.0'
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(installed).resolves.toBe(true)
    expect(out).toHaveBeenCalledWith('Windows startup task is running version 2.0.0.')
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
