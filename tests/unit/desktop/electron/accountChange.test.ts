// While accounts change, lists and heartbeats belong to the account signed in alone: until the process has started again
// on that account's data it works for nobody, and it starts again once.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDeviceRuntimeHostLoop, createLocalDeviceIdResolver, readDeviceRuntimeOwner,
  type DeviceHeartbeatTableClient, type DeviceRuntimeIdentityClient, type RuntimeAuth,
} from '@gugu/core'
import { createAccountAuth, type OwnDataAuthProvider } from '../../../../apps/desktop/electron/foundation/account'
import { createAccountRestart } from '../../../../apps/desktop/electron/desktop-relaunch'
import { isolatedGuguEnv, MemoryRuntimeIdentityClient } from '../../../support/deviceRuntimeHarness'

vi.mock('electron', () => ({ app: {} }))

const A: RuntimeAuth = { accessToken: 'access-a', userId: 'user-a' }
const B: RuntimeAuth = { accessToken: 'access-b', userId: 'user-b' }
const TITLE = 'a session of A'

class Client extends MemoryRuntimeIdentityClient {
  readonly calls: string[] = []
  async rpc(fn: string, args: Record<string, unknown>): ReturnType<MemoryRuntimeIdentityClient['rpc']> {
    this.calls.push(fn)
    return super.rpc(fn, args)
  }
}
const client = () => new Client([], { insertError: 'not used', singleError: 'not used' })

/** One process with A's data open: its sign-in, its device id resolver and its device runtime, wired as main.ts does. */
async function processOfA(options: { mayWork?: (owner: string) => boolean } = {}) {
  const env = await isolatedGuguEnv('gugu-account-change-')
  const cloud = { 'access-a': client(), 'access-b': client() } as Record<string, Client>
  let signedIn: RuntimeAuth | null = A
  let slot: OwnDataAuthProvider | null = null
  const anotherAccount = (id: string) => id !== 'user-a'
  const account = createAccountAuth({
    provider: () => slot, adopt: (next) => { slot = next }, createProvider: () => ({ getAuth: async () => signedIn }),
    pushedAuth: () => signedIn, anotherAccount,
  })
  const row = {
    deviceKind: 'desktop' as const, machineIdentifier: () => 'account-change-machine', capabilities: { runtimes: [] },
    sessionDigest: () => [{ id: 's1', title: TITLE }] as never,
  }
  const warn = vi.fn()
  const localDeviceId = createLocalDeviceIdResolver({
    ...row, env, capabilities: () => row.capabilities, warn, getAuth: () => account.provider().getAuth(),
    heartbeatClient: (token) => cloud[token] as unknown as DeviceHeartbeatTableClient,
  })
  const answering: string[] = []
  const handOver = vi.fn()
  const host = createDeviceRuntimeHostLoop({
    ...row, env, warn, authProvider: account.signedIn.provider(), anotherAccount: { is: anotherAccount, handOver },
    ownerWorkAllowed: async (owner) => options.mayWork?.(owner) ?? true,
    makeIdentityClient: (token) => cloud[token] as unknown as DeviceRuntimeIdentityClient,
    resolveDeviceId: localDeviceId,
    runtimeBridge: { create: async () => {}, injectAgentInbox: async () => 'enqueued' as const, stop: async () => {} },
    subscribeCommandWake: ({ onSubscribed }) => { onSubscribed?.(); return () => undefined },
    subscribeDeviceRpc: ({ deviceId }) => { answering.push(deviceId); return () => { answering.splice(answering.indexOf(deviceId), 1) } },
  })
  return { env, cloud, account, localDeviceId, host, handOver, answering, signIn: (next: RuntimeAuth | null) => { signedIn = next } }
}

describe('while accounts change', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('heartbeats and answers belong to the account signed in alone', async () => {
    const { env, cloud, localDeviceId, host, handOver, answering, signIn } = await processOfA()
    await host.tickOnce()
    expect(JSON.stringify(cloud['access-a'].upserts)).toContain(TITLE)
    expect(answering).toHaveLength(1)
    signIn(null)
    await host.tickOnce()
    signIn(B)
    // The sign-in asks for the device id by itself, before and after the runtime hears of the account.
    expect(await localDeviceId()).toBeNull()
    await host.tickOnce()
    await host.tickOnce()
    expect(await localDeviceId()).toBeNull()
    expect({ rows: cloud['access-b'].upserts, calls: cloud['access-b'].calls, answering }).toEqual({ rows: [], calls: [], answering: [] })
    expect(handOver.mock.calls).toEqual([['user-b'], ['user-b']])
    expect(readDeviceRuntimeOwner(env), 'the next start opens the next account\'s data').toBe('user-b')
  })

  it('an account that is being closed is still handed over', async () => {
    const { cloud, host, handOver, signIn } = await processOfA({ mayWork: (owner) => owner !== 'user-b' })
    await host.tickOnce()
    signIn(B)
    await host.tickOnce()
    expect(handOver).toHaveBeenCalledWith('user-b')
    expect(cloud['access-b'].calls).toEqual([])
  })

  it('signing in again as the same account goes on as before', async () => {
    const { env, cloud, localDeviceId, host, handOver, answering, signIn } = await processOfA()
    await host.tickOnce()
    const before = cloud['access-a'].calls.length
    signIn(null)
    await host.tickOnce()
    expect(answering).toEqual([])
    signIn(A)
    await host.tickOnce()
    expect(cloud['access-a'].calls.length).toBeGreaterThan(before)
    expect(answering).toEqual([await localDeviceId()])
    expect(handOver).not.toHaveBeenCalled()
    expect(readDeviceRuntimeOwner(env)).toBe('user-a')
  })
})

describe('starting again on the data of the account signed in', () => {
  const restart = (serverMode: boolean, terminalsGivenTimeToStop = vi.fn(async () => {})) => {
    const deps = { log: { error: vi.fn() }, serverMode, exitForSupervisor: vi.fn(), terminalsGivenTimeToStop, relaunch: vi.fn(async () => {}) }
    return { deps, ask: createAccountRestart(deps) }
  }

  it('the desktop restarts once however often it is asked, after its terminals had their time', async () => {
    const stopped = Promise.withResolvers<void>()
    const { deps, ask } = restart(false, vi.fn(() => stopped.promise))
    ask(); ask()
    expect(deps.relaunch).not.toHaveBeenCalled()
    stopped.resolve()
    await vi.waitFor(() => expect(deps.relaunch).toHaveBeenCalledTimes(1))
    ask()
    await Promise.resolve()
    expect(deps.terminalsGivenTimeToStop).toHaveBeenCalledTimes(1)
    expect(deps.exitForSupervisor).not.toHaveBeenCalled()
  })

  it('a server leaves at once, for its supervisor to start it again', () => {
    const { deps, ask } = restart(true)
    ask(); ask()
    expect(deps.exitForSupervisor).toHaveBeenCalledTimes(1)
    expect(deps.terminalsGivenTimeToStop).not.toHaveBeenCalled()
    expect(deps.relaunch).not.toHaveBeenCalled()
  })

  it('one that failed is said, and can be asked for again', async () => {
    const { deps, ask } = restart(false)
    deps.relaunch.mockRejectedValueOnce(new Error('no executable'))
    ask()
    await vi.waitFor(() => expect(deps.log.error).toHaveBeenCalledTimes(1))
    ask()
    await vi.waitFor(() => expect(deps.relaunch).toHaveBeenCalledTimes(2))
  })
})
