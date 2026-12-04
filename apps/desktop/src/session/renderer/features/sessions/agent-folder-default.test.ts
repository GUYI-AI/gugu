import { describe, expect, it } from 'vitest';
import { defaultGroupMount } from './agent-folder-default';

const local = { deviceId: 'desktop', path: '/work/reports' };
const remote = { deviceId: 'laptop', path: '/work/reports' };
const other = { deviceId: 'laptop', path: '/work/other' };

describe('the default mount for creating a group Agent', () => {
  it('prefers the last successful mount, including the same path on another device', () => {
    expect(defaultGroupMount([local, remote], remote, () => true)).toBe(remote);
  });

  it.each([null, other])('takes the first available mount for a missing or removed choice', (last) => {
    expect(defaultGroupMount([local, remote], last, () => true)).toBe(local);
  });

  it('falls back across devices when the remembered computer went offline', () => {
    expect(defaultGroupMount([remote, other, local], other, (mount) => mount.deviceId === local.deviceId)).toBe(local);
  });

  it('leaves the picker to choose another folder when all mounts are unavailable', () => {
    expect(defaultGroupMount([remote], remote, () => false)).toBeUndefined();
    expect(defaultGroupMount([], null, () => true)).toBeUndefined();
  });
});
