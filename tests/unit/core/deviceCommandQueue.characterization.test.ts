import { describe, expect, it, vi } from 'vitest'
import {
  deferDeviceCommand,
  processPendingDeviceCommandsOnce,
  type DeviceCommandHandlers,
  type ProcessDeviceCommandOptions,
} from '@gugu/core/cloud/deviceCommands'
import { RuntimeAuthExpiredError } from '@gugu/core/cloud/runtimeAuthProvider'
import { deviceCommandRow, MemoryDeviceCommandClient } from '../../support/deviceRuntimeHarness'

const DEVICE = 'fixture-device'
const TYPE = 'fixture.notify'
const NOW = '2026-05-21T00:00:01.000Z'

function fixture() {
  const row = deviceCommandRow({ type: TYPE, deviceId: DEVICE, payload: { notification: 'fixture' } })
  const client = new MemoryDeviceCommandClient([row])
  const status = () => client.row(row.id)
  function run(handler: DeviceCommandHandlers[string], options: ProcessDeviceCommandOptions = {}) {
    return processPendingDeviceCommandsOnce(client, DEVICE, { [TYPE]: handler }, {
      nowIso: () => NOW, instanceId: 'fixture-instance', createClaimToken: () => 'fixture-lease',
      settleRetryDelaysMs: [], ...options,
    })
  }
  return { row, client, status, run }
}

describe('processing claimed device queue rows', () => {
  it('leaves another instance’s command pending without attempting to claim it', async () => {
    const { client, row, run, status } = fixture()
    const handler = vi.fn()
    const from = vi.spyOn(client, 'from')

    await expect(run(handler, { resolveHolding: () => 'held-elsewhere' })).resolves.toEqual([
      { commandId: row.id, type: TYPE, claimed: false, status: 'skipped', reason: 'held-elsewhere' },
    ])

    expect(from).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
    expect(status().status).toBe('pending')
  })

  it.each([
    { name: 'transport failure', error: { message: 'fixture unavailable' }, result: 'held', persisted: 'pending' },
    { name: 'lease refusal', error: null, result: 'error', persisted: 'error' },
  ])('keeps recheck $name distinct before calling a handler', async ({ error, result, persisted }) => {
    const { client, row, run, status } = fixture()
    const originalRpc = client.rpc.bind(client)
    const rpc = vi.spyOn(client, 'rpc').mockImplementation((fn, args) => fn === 'recheck_device_command_execution'
      ? Promise.resolve({ data: false, error }) : originalRpc(fn, args))
    const handler = vi.fn()
    const onCommandFailed = vi.fn()

    await expect(run(handler, { onCommandFailed })).resolves.toMatchObject([
      { commandId: row.id, type: TYPE, claimed: true, status: result },
    ])

    expect(rpc).toHaveBeenCalledWith('recheck_device_command_execution', { p_id: row.id, p_claim_token: 'fixture-lease' })
    expect(handler).not.toHaveBeenCalled()
    expect(status().status).toBe(persisted)
    expect(onCommandFailed).toHaveBeenCalledTimes(error ? 0 : 1)
  })

  it('keeps a deferred command running until the actual result is available', async () => {
    const { row, run, status } = fixture()
    const settlement = Promise.withResolvers<{ result: string }>()
    const handler = vi.fn(() => deferDeviceCommand({ result: 'initial' }, settlement.promise))

    await expect(run(handler)).resolves.toEqual([{ commandId: row.id, type: TYPE, claimed: true, status: 'deferred' }])
    expect(handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: row.id, claim_token: 'fixture-lease', payload: { notification: 'fixture' },
    }), undefined)
    expect(status()).toMatchObject({ status: 'running', claimed_by: 'fixture-instance', claim_token: 'fixture-lease' })
    settlement.resolve({ result: 'final' })
    await vi.waitFor(() => expect(status()).toMatchObject({ status: 'done', result: { result: 'final' }, claim_token: null }))
  })

  it('retries settlement away from the tick with a fresh client and leaves the outcome intact', async () => {
    const { client, row, run, status } = fixture()
    const recovered = Promise.withResolvers<MemoryDeviceCommandClient>()
    const resolveSettleClient = vi.fn(() => recovered.promise)
      .mockRejectedValueOnce(new Error('fixture write client unavailable'))

    await expect(run(() => ({ delivered: true }), { resolveSettleClient })).resolves.toEqual([
      { commandId: row.id, type: TYPE, claimed: true, status: 'deferred' },
    ])
    expect(resolveSettleClient).toHaveBeenCalledTimes(2)
    expect(status().status).toBe('running')
    recovered.resolve(client)
    await vi.waitFor(() => expect(status()).toMatchObject({ status: 'done', result: { delivered: true } }))
  })

  it('preserves an expired settlement credential error without retrying the claimed row', async () => {
    const { run, status } = fixture()
    const error = new RuntimeAuthExpiredError('fixture expired session')
    const resolveSettleClient = vi.fn(async () => { throw error })
    const sleep = vi.fn(async () => {})

    await expect(run(() => ({}), { resolveSettleClient, sleep, settleRetryDelaysMs: [1] })).rejects.toBe(error)

    expect(resolveSettleClient).toHaveBeenCalledOnce()
    expect(sleep).not.toHaveBeenCalled()
    expect(status().status).toBe('running')
  })
})
