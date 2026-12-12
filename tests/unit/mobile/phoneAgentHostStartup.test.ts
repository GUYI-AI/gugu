import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
// @ts-expect-error -- the native phone host is a JavaScript module without declarations.
import { startPhoneAgentHost } from '../../../apps/mobile/runtime/phone-agent-host.mjs'

it('closes a failed phone startup before reporting it as failed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-phone-startup-'))
  const config = {
    ownerId: '68a158dd-1832-4671-ac02-ebde330d3d7a',
    deviceId: 'test-phone',
    supabaseUrl: 'https://test.invalid',
    supabaseAnonKey: 'test-anon',
  }
  // The host updates these in its process for the shared cloud clients.
  vi.stubEnv('GUGU_AGENT_HOME', root)
  vi.stubEnv('GUGU_SUPABASE_URL', config.supabaseUrl)
  vi.stubEnv('GUGU_SUPABASE_ANON_KEY', config.supabaseAnonKey)
  const failure = new Error('phone authentication unavailable')
  const cloud = {
    start: vi.fn().mockRejectedValue(failure),
    close: vi.fn().mockResolvedValue(undefined),
    identity: { from: vi.fn() },
  }
  const table = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
  }
  cloud.identity.from.mockReturnValue(table)
  const emit = vi.fn()
  const runTurn = vi.fn()
  const rpcFactory = vi.fn()
  const actionFactory = vi.fn()
  try {
    await expect(startPhoneAgentHost(config, {
      runTurn, cancelTurn: vi.fn(), emit, nativeCall: vi.fn(),
      cloudFactory: () => cloud, modelFactory: vi.fn(), actionFactory, rpcFactory,
    })).rejects.toBe(failure)

    expect(cloud.identity.from).toHaveBeenCalledExactlyOnceWith('gugu_devices')
    expect(table.eq.mock.calls).toEqual([['device_id', config.deviceId], ['user_id', config.ownerId]])
    expect(cloud.close).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenLastCalledWith({
      type: 'host_state', ownerId: config.ownerId, deviceId: config.deviceId,
      status: 'failed', ready: false, error: failure.message, sessions: [],
    })
    expect(cloud.close.mock.invocationCallOrder[0]).toBeLessThan(emit.mock.invocationCallOrder.at(-1)!)
    expect(actionFactory).not.toHaveBeenCalled()
    expect(rpcFactory).not.toHaveBeenCalled()
    expect(runTurn).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true })
  }
})
