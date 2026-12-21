import { describe, expect, test } from 'vitest'
import { publishDeviceRow, type DeviceRegistrationInput, type DeviceRowClient, type PublishedDeviceRows } from '@gugu/core/cloud/deviceRegistration'

const DEVICE = 'feb69a88-23d1-4ab0-9d1b-62b5087fca61'

function fakeClient(runtimes: () => string[] | null = () => []) {
  const registrations: DeviceRegistrationInput[] = []
  const updates: Record<string, unknown>[] = []
  const client: DeviceRowClient = {
    rpc: (_name, args) => {
      registrations.push(args.p_device)
      return Promise.resolve({ data: { device_id: args.p_device.device_id, created: registrations.length === 1 }, error: null })
    },
    from: () => ({
      update: (value, options) => {
        updates.push(value)
        expect(options).toEqual({ count: 'exact' })
        return {
          eq: () => ({
            not: async (column, operator, filter) => {
              expect([column, operator, filter]).toEqual(['capabilities->>runtimes', 'is', null])
              return { error: null, count: runtimes() === null ? 0 : 1 }
            },
          }),
        }
      },
    }),
  }
  return { client, registrations, updates }
}

function row(actions: unknown[], sessionDigest?: unknown[]): DeviceRegistrationInput {
  return {
    device_id: DEVICE,
    machine_id: 'fixture-machine',
    tier: 'production',
    label: 'Fixture device',
    hostname: 'fixture-host',
    platform: 'darwin',
    capabilities: { terminals: [], runtimes: ['codex'], actions: { v: 1, actions } },
    ...(sessionDigest ? { session_digest: sessionDigest } : {}),
  }
}

const ACTIONS = [{ name: 'calendar.list', input_schema: { type: 'object' } }]
const DIGEST = [{ conversationId: 'c1', title: 'One' }]

describe('publishDeviceRow', () => {
  test('writing twice with unchanged actions registers once, then renews presence alone', async () => {
    const { client, registrations, updates } = fakeClient()
    const published: PublishedDeviceRows = new Map()
    await publishDeviceRow(client, published, row(ACTIONS, DIGEST), { nowIso: '2026-01-01T00:00:00.000Z' })
    // A fresh object with the same content must not count as a change.
    await publishDeviceRow(client, published, row(structuredClone(ACTIONS), structuredClone(DIGEST)), { nowIso: '2026-01-01T00:00:30.000Z' })
    expect(registrations).toHaveLength(1)
    expect(updates).toEqual([{ status: 'online', last_seen_at: '2026-01-01T00:00:30.000Z', updated_at: '2026-01-01T00:00:30.000Z' }])
  })

  test('sends the session digest only when it changed', async () => {
    const { client, registrations, updates } = fakeClient()
    const published: PublishedDeviceRows = new Map()
    const now = { nowIso: '2026-01-01T00:00:00.000Z' }
    await publishDeviceRow(client, published, row(ACTIONS, DIGEST), now)
    const next = [{ conversationId: 'c1', title: 'Renamed' }]
    await publishDeviceRow(client, published, row(ACTIONS, next), now)
    await publishDeviceRow(client, published, row(ACTIONS, next), now)
    expect(registrations).toHaveLength(1)
    expect(updates.map((update) => update.session_digest)).toEqual([next, undefined])
  })

  test('registers again when actions change', async () => {
    const { client, registrations, updates } = fakeClient()
    const published: PublishedDeviceRows = new Map()
    const now = { nowIso: '2026-01-01T00:00:00.000Z' }
    await publishDeviceRow(client, published, row(ACTIONS), now)
    await publishDeviceRow(client, published, row([...ACTIONS, { name: 'mail.list', input_schema: {} }]), now)
    expect(registrations).toHaveLength(2)
    expect(updates).toHaveLength(0)
  })

  test('registers in full when the row lost its capabilities', async () => {
    let runtimes: string[] | null = []
    const { client, registrations, updates } = fakeClient(() => runtimes)
    const published: PublishedDeviceRows = new Map()
    const now = { nowIso: '2026-01-01T00:00:00.000Z' }
    await publishDeviceRow(client, published, row(ACTIONS, DIGEST), now)
    runtimes = null
    await publishDeviceRow(client, published, row(ACTIONS, DIGEST), now)
    expect(updates).toHaveLength(1)
    expect(registrations).toHaveLength(2)
    expect(registrations[1]?.session_digest).toEqual(DIGEST)
  })

  test('a failed write forgets what was published, so the next beat registers', async () => {
    const { client, registrations } = fakeClient()
    const published: PublishedDeviceRows = new Map()
    const now = { nowIso: '2026-01-01T00:00:00.000Z' }
    await publishDeviceRow(client, published, row(ACTIONS), now)
    const failing: DeviceRowClient = {
      ...client,
      from: () => ({ update: () => ({ eq: () => ({ not: async () => ({ error: { message: 'network down' }, count: null }) }) }) }),
    }
    await expect(publishDeviceRow(failing, published, row(ACTIONS), now)).rejects.toThrow('network down')
    expect(published.has(DEVICE)).toBe(false)
    await publishDeviceRow(client, published, row(ACTIONS), now)
    expect(registrations).toHaveLength(2)
  })

  test('a write refused for an expired token keeps what was published, so the next beat renews presence alone', async () => {
    const { client, registrations, updates } = fakeClient()
    const published: PublishedDeviceRows = new Map()
    const now = { nowIso: '2026-01-01T00:00:00.000Z' }
    await publishDeviceRow(client, published, row(ACTIONS), now)
    const refused: DeviceRowClient = {
      rpc: async () => ({ data: null, error: { message: 'JWT expired', code: 'PGRST303' } }),
      from: () => ({ update: () => ({ eq: () => ({ not: async () => ({ error: { message: 'JWT expired', code: 'PGRST303' }, count: null }) }) }) }),
    }
    await expect(publishDeviceRow(refused, published, row(ACTIONS), now)).rejects.toThrow('JWT expired')
    await expect(publishDeviceRow(refused, published, row(ACTIONS), now)).rejects.toThrow('JWT expired')
    await publishDeviceRow(client, published, row(ACTIONS), now)
    expect(registrations).toHaveLength(1)
    expect(updates).toHaveLength(1)
  })
})
