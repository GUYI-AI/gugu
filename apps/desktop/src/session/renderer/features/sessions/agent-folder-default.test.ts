import { describe, expect, it } from 'vitest';
import { agentFolderPlaces, agentHasFolder, defaultFolder, usableFirst } from './agent-folder-default';
import { hostAcceptsWork } from '@shared/remote-hosts';
import { machineAcceptsWork } from '@renderer/features/remote-hosts/machine-choice';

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

  it('orders task mounts by the last choice, then by computer and date, listing each place once', () => {
    expect(agentFolderPlaces([...mounts, mounts[0]!], { remembered: other, owned, first: 'desktop' })).toEqual([other, local]);
    expect(agentFolderPlaces(mounts, { remembered: null, owned, first: 'desktop' })).toEqual([local, other]);
  });

  it('does not add a remembered path that has no task mount on that device', () => {
    expect(agentFolderPlaces(mounts, { remembered: remote, owned, first: null })).toEqual([other, local]);
  });
});

describe('the folder menu\'s order', () => {
  const asleep = { deviceId: 'mini', path: '/srv/asleep' };
  const notes = { deviceId: 'mini', path: '/srv/notes' };
  const phone = { deviceId: 'phone', path: '' };
  const usable = (place: { deviceId: string }) => place.deviceId !== 'mini';

  it('usable folders first, then the phone\'s row, then the ones that cannot be used, each part in its order', () => {
    expect(usableFirst([asleep, local, notes, other], usable, [phone])).toEqual([local, other, phone, asleep, notes]);
  });

  it('without a phone row (the desktop, a group): usable, then unusable', () => {
    expect(usableFirst([asleep, local, other], usable)).toEqual([local, other, asleep]);
  });
});

// One source for 「can this computer be chosen」: `deviceAcceptsWork` (dev management 12-06). A sleeping cloud computer is
// woken by the work it is given, so it counts; an offline one does not.
describe('which computers can be chosen for new work', () => {
  it.each([
    [{ isOnline: true }, true],
    [{ isOnline: false }, false],
    [{ isOnline: false, cloudComputer: 'asleep' as const }, true],
    [{ isOnline: false, cloudComputer: 'waking' as const }, true],
    [{ isOnline: false, cloudComputer: 'awake' as const }, false],
  ])('a device row %o: %s', (device, expected) => {
    expect(hostAcceptsWork(device)).toBe(expected);
  });

  it('a missing row cannot be chosen', () => {
    expect(hostAcceptsWork(null)).toBe(false);
  });

  it.each([
    [{ isLocal: false, isOnline: false, cloudComputer: 'wake-failed' as const }, true],
    [{ isLocal: false, isOnline: false, cloudComputer: 'asleep' as const }, true],
    [{ isLocal: false, isOnline: false, needsSignIn: true }, true],
    [{ isLocal: false, isOnline: false }, false],
    [{ isLocal: true, isOnline: false }, true],
  ])('a machine-picker row %o: %s', (machine, expected) => {
    expect(machineAcceptsWork(machine)).toBe(expected);
  });
});

describe('whether a new Agent gets a folder (the starters follow it; desktop and phone)', () => {
  const read = { picked: undefined, defaultPlace: local, mounts: [local], thisComputer: 'desktop', rosterRead: true };

  it('is the default once the mounts and computers are read', () => {
    expect(agentHasFolder(read)).toBe(true);
    expect(agentHasFolder({ ...read, defaultPlace: undefined })).toBe(false);
    expect(agentHasFolder({ ...read, mounts: [], defaultPlace: undefined, rosterRead: false })).toBe(false);
  });

  it('is not known while the mounts are not read', () => {
    expect(agentHasFolder({ ...read, mounts: undefined, defaultPlace: undefined })).toBeUndefined();
  });

  it('is not known while this computer is not known', () => {
    expect(agentHasFolder({ ...read, thisComputer: undefined })).toBeUndefined();
  });

  it("waits for the roster only for another computer's mount", () => {
    expect(agentHasFolder({ ...read, mounts: [local, remote], defaultPlace: undefined, rosterRead: false })).toBeUndefined();
    expect(agentHasFolder({ ...read, rosterRead: false })).toBe(true);
    // A phone is no computer of its own: every mount is another computer's.
    expect(agentHasFolder({ ...read, mounts: [remote], defaultPlace: undefined, thisComputer: null, rosterRead: false })).toBeUndefined();
    expect(agentHasFolder({ ...read, mounts: [remote], defaultPlace: remote, thisComputer: null })).toBe(true);
  });

  it('follows what was picked, whatever is still being read', () => {
    expect(agentHasFolder({ picked: true, defaultPlace: undefined, mounts: undefined, thisComputer: undefined, rosterRead: false })).toBe(true);
    expect(agentHasFolder({ ...read, picked: false })).toBe(false);
  });

  it('does not wait for the folder memory: it ranks the mounts, never adds one', () => {
    const owned = { remembered: undefined, owned: () => true, first: 'desktop' };
    const mounts = [{ ...local, createdAt: '2026-12-01' }, { ...remote, createdAt: '2026-12-02' }];
    const before = agentFolderPlaces(mounts, owned);
    const after = agentFolderPlaces(mounts, { ...owned, remembered: remote });
    expect(after).toHaveLength(before.length);
    expect(Boolean(defaultFolder(before, undefined, () => true))).toBe(Boolean(defaultFolder(after, remote, () => true)));
  });
});
