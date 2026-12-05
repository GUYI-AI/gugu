import { describe, expect, it } from 'vitest';
import { orderMachines, type MachineChoice } from './machine-choice';

describe('orderMachines', () => {
  it('keeps every machine in place while it goes offline or a cloud computer sleeps; this machine stays first', () => {
    const machines = (studio: Partial<MachineChoice>): MachineChoice[] => [
      { id: 'w', label: 'Studio', isLocal: false, isOnline: true, ...studio },
      { id: 'c', label: 'Cloud', isLocal: false, isOnline: false, cloudComputer: 'asleep' },
      { id: 't', label: 'Tower', isLocal: false, isOnline: true },
      { id: 'g', label: 'Laptop', isLocal: false, isOnline: false, lastSeenAt: '2026-12-05T00:00:00.000Z' },
      { id: 'l', label: 'Here', isLocal: true, isOnline: true },
    ];
    const expected = ['Here', 'Cloud', 'Laptop', 'Studio', 'Tower'];
    for (const state of [{}, { outdated: 'updating' as const }, { isOnline: false, lastSeenAt: '2026-12-05T04:00:00.000Z' }, { isOnline: false, lastSeenAt: null }]) {
      expect(orderMachines(machines(state), 'en').map((m) => m.label)).toEqual(expected);
    }
  });
});
