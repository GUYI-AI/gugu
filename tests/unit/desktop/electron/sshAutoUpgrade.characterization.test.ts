import { describe, expect, it, vi } from 'vitest'
import { VERSION_RESTART_RPC, VERSION_RETRY_RPC } from '@gugu/core/cloud/serverMachineHealth'
import type { DeviceCapabilities } from '@gugu/core/shared/types/chat'
import {
  createSshAutoUpgrader,
  sshServerUpgradeRunner,
} from '../../../../apps/desktop/electron/server/ssh-install/auto-upgrade'
import { InstallRun } from '../../../../apps/desktop/electron/server/ssh-install/runner'

type RunUpgrade = Parameters<typeof createSshAutoUpgrader>[0]['run']
type State = NonNullable<Awaited<ReturnType<RunUpgrade>>>
const DEVICE = 'fixture-device'
const TARGET = { destination: 'fixture.invalid', display: 'Fixture' }

function state(overrides: Partial<State> = {}): State {
  return { ...new InstallRun('fixture', TARGET.display, () => {}).snapshot(), ...overrides }
}

describe('desktop upgrade observation', () => {
  it('coalesces requests in progress and emits each visible progress value once', async () => {
    const finished = Promise.withResolvers<State>()
    const run = vi.fn<RunUpgrade>((_, publish) => {
      const step = { id: 'download', status: 'running' } as const
      publish(state({ steps: [step] }))
      for (const done of [1, 1, 7]) {
        publish(state({ steps: [{ ...step, progress: { phase: 'download', done, total: 4 } }] }))
      }
      return finished.promise
    })
    const emit = vi.fn()
    const upgrade = createSshAutoUpgrader({ run, emit })

    expect(upgrade.request(DEVICE, { now: true })).toBe(true)
    expect(upgrade.request(DEVICE)).toBe(true)
    expect(upgrade.upgrading(DEVICE)).toBe(true)
    expect(run).toHaveBeenCalledExactlyOnceWith(DEVICE, expect.any(Function), { now: true })
    finished.resolve(state({ finished: true, steps: [{ id: 'service', status: 'done' }] }))
    await vi.waitFor(() => expect(upgrade.upgrading(DEVICE)).toBe(false))

    expect(emit.mock.calls).toEqual([
      [{ deviceId: DEVICE, phase: 'updating', percent: null }],
      [{ deviceId: DEVICE, phase: 'updating', percent: 25 }],
      [{ deviceId: DEVICE, phase: 'updating', percent: 100 }],
      [{ deviceId: DEVICE, phase: 'done' }],
    ])
  })

  it('preserves confirmation states, cooldown, force retry and the outdated-desktop guard', async () => {
    const run = vi.fn<RunUpgrade>()
      .mockResolvedValueOnce(state({ awaitingConfirmation: true }))
      .mockResolvedValueOnce(state({ unconfirmed: { request: 9, reportedVersion: 'old', update: null } }))
      .mockResolvedValueOnce(state({ finished: true, failure: { step: 'service', reason: 'agentsRunning' } }))
      .mockResolvedValueOnce(state({ finished: true, failure: { step: 'service', reason: 'serverTooOld', detail: 'fixture reinstall' } }))
    const emit = vi.fn()
    let now = 0
    const upgrade = createSshAutoUpgrader({ run, emit, now: () => now, cooldownMs: 10 })
    const idle = () => vi.waitFor(() => expect(upgrade.upgrading(DEVICE)).toBe(false))

    expect(upgrade.request(DEVICE, { desktopTooOld: true })).toBe(false)
    expect(emit).toHaveBeenLastCalledWith({ deviceId: DEVICE, phase: 'desktopTooOld' })
    expect(run).not.toHaveBeenCalled()
    expect(upgrade.request(DEVICE)).toBe(true)
    await idle()
    expect(emit).toHaveBeenLastCalledWith({ deviceId: DEVICE, phase: 'confirmationRequired' })
    expect(upgrade.request(DEVICE)).toBe(false)

    expect(upgrade.request(DEVICE, { force: true })).toBe(true)
    await idle()
    expect(emit).toHaveBeenLastCalledWith({
      deviceId: DEVICE, phase: 'unconfirmed', request: 9, reportedVersion: 'old', update: null,
    })
    now = 10
    expect(upgrade.request(DEVICE)).toBe(true)
    await idle()
    expect(emit).toHaveBeenLastCalledWith({ deviceId: DEVICE, phase: 'waitingIdle' })

    expect(upgrade.request(DEVICE, { force: true })).toBe(true)
    await idle()
    expect(emit).toHaveBeenLastCalledWith({ deviceId: DEVICE, phase: 'failed', reinstall: 'fixture reinstall' })
  })
})

const prepared: DeviceCapabilities = {
  terminals: [], runtimes: [],
  server_confirmed_restart: true, server_update: { state: 'ready', version: 'next' },
}

function preparedRun(overrides: Partial<Parameters<typeof sshServerUpgradeRunner>[0]> = {}) {
  const readCapabilities = vi.fn<() => Promise<DeviceCapabilities | null>>().mockResolvedValue(prepared)
  const call = vi.fn<Parameters<typeof sshServerUpgradeRunner>[0]['call']>()
    .mockResolvedValue({ result: { requested: true, at: 12 } })
  const spawnSsh = vi.fn((): never => { throw new Error('Unexpected fixture process') })
  const targetFor = vi.fn(async (): Promise<typeof TARGET | null> => TARGET)
  const sleep = vi.fn(async (_ms: number) => {})
  const run = sshServerUpgradeRunner({
    targetFor, currentUserId: async () => 'fixture', readCapabilities, call,
    channel: 'stable', controlPath: () => null, spawnSsh, sleep, ...overrides,
  })
  return { targetFor, readCapabilities, call, spawnSsh, sleep, run }
}

describe('prepared server update receipts', () => {
  it('returns null without a mapped target and does not probe a device', async () => {
    const f = preparedRun()
    f.targetFor.mockResolvedValue(null)

    await expect(f.run(DEVICE, vi.fn())).resolves.toBeNull()

    expect(f.readCapabilities).not.toHaveBeenCalled()
    expect(f.call).not.toHaveBeenCalled()
    expect(f.spawnSsh).not.toHaveBeenCalled()
  })

  it('asks an unconfirmed update to wait for idle rather than recording a successful switch', async () => {
    const f = preparedRun()

    await expect(f.run(DEVICE, vi.fn())).resolves.toMatchObject({
      finished: true, failure: { step: 'service', reason: 'agentsRunning' },
    })
    expect(f.call).toHaveBeenCalledExactlyOnceWith(DEVICE, VERSION_RETRY_RPC, {}, { timeoutMs: 15_000 })
    expect(f.spawnSsh).not.toHaveBeenCalled()
  })

  it('waits for the matching heartbeat receipt before confirming a restart', async () => {
    const f = preparedRun()
    f.readCapabilities.mockResolvedValueOnce(prepared)
      .mockResolvedValueOnce({ ...prepared, server_update_outcome: { request: 11, kind: 'switched' } })
      .mockResolvedValueOnce({ ...prepared, server_update_outcome: { request: 12, kind: 'switched' } })

    const outcome = await f.run(DEVICE, vi.fn(), { now: true })

    expect(f.call).toHaveBeenCalledExactlyOnceWith(
      DEVICE, VERSION_RESTART_RPC, { version: 'next', confirmed: true }, { timeoutMs: 15_000 },
    )
    expect(f.sleep).toHaveBeenCalledExactlyOnceWith(2_000)
    expect(outcome).toMatchObject({ finished: true, failure: null })
    expect(outcome?.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'service', status: 'done', version: 'next' }),
      expect.objectContaining({ id: 'login', status: 'skipped' }),
    ]))
    expect(f.spawnSsh).not.toHaveBeenCalled()
  })

  it('preserves an unconfirmed request after the observation deadline', async () => {
    const now = vi.fn(() => 600_000).mockReturnValueOnce(0).mockReturnValueOnce(0)
    const f = preparedRun({ now })
    const reported = { ...prepared, app_version: 'old' }
    f.readCapabilities.mockResolvedValueOnce(prepared).mockResolvedValueOnce(reported)

    await expect(f.run(DEVICE, vi.fn(), { now: true })).resolves.toMatchObject({
      finished: false, failure: null, unconfirmed: { request: 12, reportedVersion: 'old', update: reported.server_update },
    })
    expect(f.sleep).toHaveBeenCalledExactlyOnceWith(2_000)
    expect(f.spawnSsh).not.toHaveBeenCalled()
  })
})
