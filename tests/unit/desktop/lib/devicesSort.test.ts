import { expect, it } from 'vitest'
import { sortDevices } from '@/lib/devicesSort'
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
