import { describe, expect, it, vi } from 'vitest'
import {
  CloudComputerError,
  createCloudComputerClient,
  wakeCloudComputerUntilOnline,
  type CloudComputerSnapshot,
  type CloudComputerState,
} from '../../../packages/core/src/cloud/cloudComputer'

const baseUrl = 'https://cloud-computer.example.invalid'

function snapshot(state: CloudComputerState, overrides: Partial<CloudComputerSnapshot> = {}): CloudComputerSnapshot {
  return { state, deviceId: 'remote', error: null, since: null, ...overrides }
}

function readiness(...initial: CloudComputerSnapshot[]) {
  const client = {
    state: vi.fn(async () => snapshot('awake')),
    wake: vi.fn(async () => {}),
  }
  for (const value of initial) client.state.mockResolvedValueOnce(value)
  let timestamp = 0
  return {
    client,
    deviceId: 'remote',
    isOnline: vi.fn(async () => true),
    onSnapshot: vi.fn(),
    now: () => timestamp,
    sleep: vi.fn(async (ms: number) => { timestamp += ms }),
  }
}

describe('cloud computer wake readiness', () => {
  it('wakes with the original purpose and waits for a matching heartbeat after the machine is awake', async () => {
    const states = [snapshot('asleep'), snapshot('waking'), snapshot('awake'), snapshot('awake')]
    const fixture = readiness(...states)
    const { signal } = new AbortController()
    fixture.isOnline.mockResolvedValueOnce(false)

    await expect(wakeCloudComputerUntilOnline({ ...fixture, signal, purpose: 'move_out' })).resolves.toBe('online')

    expect(fixture.client.wake).toHaveBeenCalledExactlyOnceWith({ purpose: 'move_out' }, signal)
    expect(fixture.client.state.mock.calls).toEqual([[signal], [signal], [signal], [signal]])
    expect(fixture.onSnapshot.mock.calls).toEqual(states.map(value => [value]))
    expect(fixture.isOnline.mock.calls).toEqual([['remote'], ['remote']])
    expect(fixture.sleep.mock.calls).toEqual([[2000], [2000], [2000]])
  })

  it('returns not-cloud when the account snapshot belongs to a different device', async () => {
    const first = snapshot('asleep', { deviceId: 'another' })
    const fixture = readiness(first)

    await expect(wakeCloudComputerUntilOnline(fixture)).resolves.toBe('not-cloud')

    expect(fixture.onSnapshot).toHaveBeenCalledExactlyOnceWith(first)
    expect(fixture.client.wake).not.toHaveBeenCalled()
    expect(fixture.isOnline).not.toHaveBeenCalled()
  })

  it('forwards refusal and provider error codes and treats a disappearing machine as a failure', async () => {
    const refused = readiness(snapshot('waking'))
    refused.client.wake.mockRejectedValue(new CloudComputerError(402, 'credits_exhausted', 'no credits'))
    await expect(wakeCloudComputerUntilOnline(refused)).rejects.toMatchObject({
      reason: 'refused', code: 'credits_exhausted', message: 'no credits',
    })

    const providerError = readiness(snapshot('error', { error: 'did not start', reason: 'server_start_failed' }))
    await expect(wakeCloudComputerUntilOnline(providerError)).rejects.toMatchObject({
      reason: 'failed', code: 'server_start_failed', message: 'did not start',
    })

    await expect(wakeCloudComputerUntilOnline(readiness(snapshot('provisioning'), snapshot('none'))))
      .rejects.toMatchObject({ reason: 'failed', code: 'not_found' })
  })

  it('preserves snapshot request failures, caller cancellation, and polling timeout', async () => {
    const fetchFailure = readiness()
    fetchFailure.client.state.mockRejectedValue(new CloudComputerError(503, 'busy', 'unavailable'))
    await expect(wakeCloudComputerUntilOnline(fetchFailure))
      .rejects.toMatchObject({ reason: 'failed', code: 'busy', message: 'unavailable' })

    const canceled = readiness()
    const controller = new AbortController()
    const reason = new Error('cancel fixture')
    controller.abort(reason)
    await expect(wakeCloudComputerUntilOnline({ ...canceled, signal: controller.signal })).rejects.toBe(reason)
    expect(canceled.client.state).not.toHaveBeenCalled()

    const timingOut = readiness()
    timingOut.isOnline.mockResolvedValue(false)
    await expect(wakeCloudComputerUntilOnline({ ...timingOut, timeoutMs: 2000 }))
      .rejects.toMatchObject({ reason: 'timeout', message: 'cloud computer did not come online within 2 s' })
    expect(timingOut.sleep).toHaveBeenCalledExactlyOnceWith(2000)
  })
})

describe('cloud computer client request and response contract', () => {
  it('reads current auth for each request and forwards the version and wake payloads', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ state: 'awake', deviceId: ' remote ' }))
      .mockResolvedValueOnce(Response.json({ status: 'updating', version: '2' }))
      .mockResolvedValueOnce(Response.json({ status: 'ready', version: '2' }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
    const accessToken = vi.fn(async () => 'token-2').mockResolvedValueOnce('token-1')
    const client = createCloudComputerClient({ baseUrl, accessToken, anonKey: 'public-key', fetch })
    if (!client.matchVersion) throw new Error('Cloud computer client has no version matching method')
    const { signal } = new AbortController()

    await expect(client.state(signal)).resolves.toMatchObject({ state: 'awake', deviceId: 'remote' })
    await expect(client.matchVersion('remote /', true, signal)).resolves.toEqual({ status: 'updating', version: '2' })
    await expect(client.matchVersion('remote /', false, signal)).resolves.toEqual({ status: 'ready', version: '2' })
    await expect(client.wake({ purpose: 'move_out' }, signal)).resolves.toBeUndefined()

    expect(accessToken).toHaveBeenCalledTimes(4)
    expect(fetch.mock.calls.map(([request, init]) => [request, init?.method, init?.body])).toEqual([
      [baseUrl + '/state', 'GET', undefined],
      [baseUrl + '/version-match', 'POST', '{"deviceId":"remote /"}'],
      [baseUrl + '/version-match?deviceId=remote+%2F', 'GET', undefined],
      [baseUrl + '/wake', 'POST', '{"purpose":"move_out"}'],
    ])
    expect(fetch.mock.calls[0]![1]?.headers).toEqual({ Authorization: 'Bearer token-1', apikey: 'public-key' })
    expect(fetch.mock.calls[1]![1]?.headers).toEqual({
      Authorization: 'Bearer token-2', apikey: 'public-key', 'Content-Type': 'application/json',
    })
  })

  it('rejects invalid state and version payloads and preserves provider error details', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('not json'))
      .mockResolvedValueOnce(Response.json({ state: 'unknown' }))
      .mockResolvedValueOnce(Response.json({ status: 'ready' }))
      .mockResolvedValueOnce(Response.json({ error: 'busy', message: 'try again' }, { status: 409 }))
    const client = createCloudComputerClient({ baseUrl, fetch, accessToken: async () => 'fixture' })
    if (!client.matchVersion) throw new Error('Cloud computer client has no version matching method')

    await expect(client.state()).rejects.toMatchObject({ status: 200, code: 'bad_response' })
    await expect(client.state()).rejects.toMatchObject({ status: 200, code: 'bad_response' })
    await expect(client.matchVersion('remote', false)).rejects.toMatchObject({ status: 200, code: 'bad_response' })
    await expect(client.destroy()).rejects.toMatchObject({ status: 409, code: 'busy', message: 'try again' })
  })
})
