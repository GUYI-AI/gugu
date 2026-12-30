import { describe, expect, it } from 'vitest';
import type { Device } from '@gugu/core/shared/types/chat';
import { computersOf } from './agent-card';

const row = (device_id: string, label: string, more: Partial<Device> & { host_kind?: 'server' | 'desktop' | 'phone' } = {}): Device => {
  const { host_kind, ...rest } = more;
  return {
    device_id, machine_id: null, label, platform: 'linux', is_online: true, last_seen_at: '2026-12-29T10:00:00Z',
    capabilities: { terminals: [], runtimes: [], ...(host_kind ? { host_kind } : {}) }, ...rest,
  } as unknown as Device;
};

describe('gugu.computers()', () => {
  it('lists each computer once, this one first, and no phone', () => {
    const computers = computersOf([
      row('lab', 'Lab', { host_kind: 'server' }),
      row('phone', 'Phone', { host_kind: 'phone' }),
      row('desk-beta', 'Desk', { machine_id: 'm1', host_kind: 'desktop', last_seen_at: '2026-12-29T11:00:00Z' }),
      row('desk', 'Desk', { machine_id: 'm1', host_kind: 'desktop', is_current_device: true }),
      row('away', 'Away', { is_online: false }),
    ], 'en');
    expect(computers).toEqual([
      // Named by the registration that is this gugu, though the other was seen later.
      { id: 'device:desk', name: 'Desk', thisComputer: true, online: true, screen: true },
      // A computer too old to say what it is counts as one with a screen.
      { id: 'device:away', name: 'Away', thisComputer: false, online: false, screen: true },
      { id: 'device:lab', name: 'Lab', thisComputer: false, online: true, screen: false },
    ]);
  });
});
