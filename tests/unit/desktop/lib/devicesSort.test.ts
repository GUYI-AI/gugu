import { expect, it } from 'vitest'
import { partitionPhones, sortDevices } from '@/lib/devicesSort'
import { device } from '../../../support/testHarness'

const labels = (list: readonly { label: string }[]) => list.map(d => d.label)

// Updating keeps the heartbeat (online); restarting after an update and plain offline both drop it; an asleep cloud computer is offline but takes work.
it('keeps every device in place while its state moves between online, updating, restarting, offline and asleep; this machine stays first', () => {
  const fleet = (studio: Parameters<typeof device>[2]) => [
    device('w', [], { label: 'Studio', ...studio }),
    device('t', [], { label: 'Tower' }),
    device('g', [], { label: 'Laptop', is_online: false, status: 'offline' }),
    device('m', [], { label: 'Here', is_current_device: true, is_online: false, status: 'offline' }),
    device('a', [], { label: 'Atlas' }),
  ]
  const expected = ['Here', 'Atlas', 'Laptop', 'Studio', 'Tower']
  for (const state of [
    { is_online: true, status: 'online' as const },
    { is_online: false, status: 'offline' as const, last_seen_at: '2026-12-05T04:00:00.000Z' },
    { is_online: false, status: 'offline' as const, last_seen_at: '2026-01-01T00:00:00.000Z' },
    { is_online: false, status: 'offline' as const, cloud_computer: 'asleep' as const },
  ]) {
    expect(labels(sortDevices(fleet(state), 'en'))).toEqual(expected)
  }
})

it('reads numbers in names by value: mac2 before mac10', () => {
  const list = [device('b', [], { label: 'mac10' }), device('a', [], { label: 'mac2' }), device('c', [], { label: 'mac1' })]
  expect(labels(sortDevices(list, 'en'))).toEqual(['mac1', 'mac2', 'mac10'])
})

it('reuses a correctly marked phone and clears its local flag on iOS host withdrawal', () => {
  const host = device('host', [], { is_current_device: true,
    capabilities: { terminals: [], host_kind: 'phone', host_runtime_capability: 1, runtimes: ['pi'] } })
  const camera = device('camera', [], { capabilities: { terminals: [], host_kind: 'phone', runtimes: [] } })
  const { machines, phones } = partitionPhones([host, camera], 'host', true, true)
  expect(machines[0]).toBe(host)
  expect(phones[0].is_current_device).toBe(false)
  expect(partitionPhones(machines, null, true, true).machines[0].is_current_device).toBe(false)
  expect(host.is_current_device).toBe(true)
})

it('marks an action-only phone outside iOS without overwriting other device identities', () => {
  const computer = device('computer', [], { is_current_device: true })
  const phone = device('phone', [], { capabilities: { terminals: [], host_kind: 'phone', runtimes: [] } })
  const { machines, phones } = partitionPhones([computer, phone], 'phone', false, true)
  expect(machines[0]).toBe(computer)
  expect(phones[0].is_current_device).toBe(true)
  expect(partitionPhones([phone], null, false, true).phones[0]).toBe(phone)
})

it('counts a hosting phone as action-only where the installation offers no phone agents', () => {
  const computer = device('computer', [])
  const phone = device('phone', [], { capabilities: { terminals: [], host_kind: 'phone', host_runtime_capability: 1, runtimes: ['pi'] } })
  const { machines, phones } = partitionPhones([computer, phone], null, false, false)
  expect(machines).toEqual([computer])
  expect(phones).toEqual([phone])
})
