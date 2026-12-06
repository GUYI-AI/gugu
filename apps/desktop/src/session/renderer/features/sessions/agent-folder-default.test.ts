import { describe, expect, it } from 'vitest';
import { agentFolderPlaces, defaultFolder } from './agent-folder-default';

const local = { deviceId: 'desktop', path: '/work/reports' };
const remote = { deviceId: 'laptop', path: '/work/reports' };
const other = { deviceId: 'laptop', path: '/work/other' };

describe('the default folder for a new Agent, in a group or not (desktop and phone)', () => {
  it('prefers the last successful mount, including the same path on another device', () => {
    expect(defaultFolder([local, remote], remote, () => true)).toBe(remote);
  });

  it.each([null, other])('takes the first available mount for a missing or removed choice', (last) => {
    expect(defaultFolder([local, remote], last, () => true)).toBe(local);
  });

  it('falls back across devices when the remembered computer went offline', () => {
    expect(defaultFolder([remote, other, local], other, (mount) => mount.deviceId === local.deviceId)).toBe(local);
  });

  it('leaves the picker to choose another folder when all mounts are unavailable', () => {
    expect(defaultFolder([remote], remote, () => false)).toBeUndefined();
    expect(defaultFolder([], null, () => true)).toBeUndefined();
  });
});

describe('the folders offered to a new Agent', () => {
  const mounts = [
    { deviceId: 'laptop', path: '/work/other', createdAt: '2026-12-01T00:00:00Z' },
    { deviceId: 'desktop', path: '/work/reports', createdAt: '2026-12-02T00:00:00Z' },
    { deviceId: 'phone', path: '/sdcard', createdAt: '2026-12-02T00:00:00Z' },
  ];
  const owned = (id: string) => id !== 'phone';

  it('in a group: the group\'s mounts, nothing else', () => {
    expect(agentFolderPlaces({ groupMounts: [remote], remembered: local, mounts, owned, first: 'desktop' })).toEqual([remote]);
  });

  it('outside one: the folder used last, then my computers\' mounts, the first computer\'s first, each once', () => {
    expect(agentFolderPlaces({ groupMounts: null, remembered: other, mounts, owned, first: 'desktop' }))
      .toEqual([other, local]);
    expect(agentFolderPlaces({ groupMounts: null, remembered: null, mounts, owned, first: null }))
      .toEqual([other, local]);
  });
});
