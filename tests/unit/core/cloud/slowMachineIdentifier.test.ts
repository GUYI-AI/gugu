import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'

const registry = vi.hoisted(() => ({ reads: 0, answer: () => {} }))
vi.mock('node:os', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:os')>()), platform: () => 'win32' }))
vi.mock('../../../../packages/core/src/local/childProcess', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../packages/core/src/local/childProcess')>()),
  // reg.exe, stopped by the signal it is given as the real one is.
  execFile: Object.assign(() => undefined, {
    [promisify.custom]: (_file: string, _args: string[], { signal }: { signal: AbortSignal }) => new Promise((resolve, reject) => {
      registry.reads += 1
      registry.answer = () => resolve({ stdout: '    MachineGuid    REG_SZ    busy-computer\r\n', stderr: '' })
      signal.addEventListener('abort', () => reject(signal.reason))
    }),
  }),
}))

const { deterministicDeviceId, resolveLocalDeviceId } = await import('@gugu/core/cloud/deviceRuntime')

describe('a machine identifier that takes longer to read than one attempt waits', () => {
  it('is read once: the attempt that gave up leaves the read to the next one', async () => {
    const home = await mkdtemp(join(tmpdir(), 'gugu-slow-id-'))
    const attempt = () => resolveLocalDeviceId({
      userId: 'user-1', deviceKind: 'desktop', env: { HOME: home, GUGU_HOME: join(home, '.state') },
      heartbeatClient: { rpc: async (_name: string, { p_device }: { p_device: { device_id: string } }) => (
        { data: { device_id: p_device.device_id, created: true }, error: null }) } as never,
      operationTimeouts: { machineIdentifierMs: 20 },
    })
    await expect(attempt()).rejects.toMatchObject({ code: 'DEVICE_ID_UNREADABLE' })

    registry.answer()

    await expect(attempt()).resolves.toBe(deterministicDeviceId('busy-computer', 'user-1'))
    expect(registry.reads).toBe(1)
  })
})
