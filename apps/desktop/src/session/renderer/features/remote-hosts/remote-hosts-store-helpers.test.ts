import { describe, expect, it } from 'vitest';
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract';
import type { DisplayIdentity, Profile } from '@/lib/displayIdentity';
import type { CloudComputerWakeFailure, RemoteHostDevice } from '@/session/shared/remote-hosts';
import {
  cameBackOnline,
  deviceIdFromRemoteKey,
  dialsAfter,
  directoryPeerOf,
  engineOf,
  homeDirsWithout,
  isRemoteKey,
  linkNeedsReopen,
  machineConnectionState,
  machineListMissing,
  pickableMachineIdsOf,
  projectNameOf,
  remoteSessionKey,
  wakeFailureOf,
} from './remote-hosts-store-machines';

const device = (overrides: Partial<RemoteHostDevice> = {}): RemoteHostDevice => ({
  id: 'dev-1',
  label: 'Linux 3',
  isOnline: true,
  platform: 'linux',
  lastSeenAt: null,
  sessionDigest: null,
  directTerminal: false,
  ...overrides,
});

const summary = (overrides: Partial<SessionpageSessionSummary> = {}): SessionpageSessionSummary => ({
  conversationId: 'conv-1',
  projectId: 'proj-1',
  title: 'Fix the build',
  harness: 'claude',
  lastInteractedAt: '2026-01-02T03:04:05.000Z',
  ...overrides,
}) as SessionpageSessionSummary;

const profile = (overrides: Partial<Profile> = {}): Profile => ({
  id: 'agent-1', bio: null, agent_public: null, desired_status: null, device_id: null, category: null, is_official: null,
  local_path: null, updated_at: null, ...overrides,
} as Profile);
const identity = (overrides: Partial<DisplayIdentity> = {}): DisplayIdentity => ({
  display_name: 'Codex 8',
  gugu_number: 42,
  ...overrides,
}) as DisplayIdentity;

describe('remote keys', () => {
  it('builds remote:<deviceId>', () => {
    expect(remoteSessionKey('dev-1')).toBe('remote:dev-1');
    expect(remoteSessionKey('')).toBe('remote:');
  });

  it('recognises only strings that start with the lower-case prefix', () => {
    expect(isRemoteKey('remote:dev-1')).toBe(true);
    expect(isRemoteKey('remote:')).toBe(true);
    expect(isRemoteKey('Remote:dev-1')).toBe(false);
    expect(isRemoteKey('local')).toBe(false);
    expect(isRemoteKey('')).toBe(false);
    expect(isRemoteKey(null)).toBe(false);
    expect(isRemoteKey(undefined)).toBe(false);
  });

  it('reads the device id up to the next colon; a non-remote key gives null', () => {
    expect(deviceIdFromRemoteKey('remote:dev-1')).toBe('dev-1');
    expect(deviceIdFromRemoteKey('remote:dev-1:proj-1')).toBe('dev-1');
    expect(deviceIdFromRemoteKey('remote:')).toBe('');
    expect(deviceIdFromRemoteKey('remote::x')).toBe('');
    expect(deviceIdFromRemoteKey('dev-1')).toBeNull();
  });
});

describe('engineOf', () => {
  it('maps a harness id to its agent type', () => {
    expect(engineOf('claude')).toBe('claude-code');
    expect(engineOf('cc')).toBe('claude-code');
    expect(engineOf(' Codex ')).toBe('codex');
    expect(engineOf('gemini-cli')).toBe('gemini');
    expect(engineOf('kimi')).toBe('kimi');
  });

  it('an empty harness is the default agent type', () => {
    expect(engineOf('')).toBe('claude-code');
  });

  it('keeps a harness this desktop does not know as it is', () => {
    expect(engineOf('some-new-harness')).toBe('some-new-harness');
  });
});

describe('wakeFailureOf', () => {
  it('gives the failure only for a failed wake', () => {
    const failure: CloudComputerWakeFailure = { reason: 'timeout', code: null, message: 'took too long' };
    expect(wakeFailureOf({ status: 'failed', failure })).toBe(failure);
    expect(wakeFailureOf({ status: 'waking' })).toBeNull();
    expect(wakeFailureOf(undefined)).toBeNull();
  });
});

describe('pickableMachineIdsOf', () => {
  it('lists one representative per machine and leaves out this machine and assistant homes', () => {
    const hosts = [
      device({ id: 'old', machineId: 'remote', isOnline: false }),
      device({ id: 'active', machineId: 'remote' }),
      device({ id: 'local-other-version', machineId: 'local' }),
      device({ id: 'local-current', machineId: 'local', isCurrentMachine: true, isOnline: false }),
      device({ id: 'assistant', machineId: 'home', cloudComputerHost: true }),
      device({ id: 'other', machineId: 'different-hardware' }),
    ].map((host) => ({ device: host }));
    expect(pickableMachineIdsOf(hosts, 'en')).toEqual(['active', 'other']);
  });

  it('keeps devices without a machine id apart, and among offline ones picks the most recently seen', () => {
    const hosts = [
      device({ id: 'a' }),
      device({ id: 'b' }),
      device({ id: 'seen-earlier', machineId: 'm', isOnline: false, lastSeenAt: '2026-01-01T00:00:00.000Z' }),
      device({ id: 'seen-later', machineId: 'm', isOnline: false, lastSeenAt: '2026-02-01T00:00:00.000Z' }),
    ].map((host) => ({ device: host }));
    expect(pickableMachineIdsOf(hosts, 'en')).toEqual(['a', 'b', 'seen-later']);
  });

  it('lists machines by name, whatever their state, so a machine going offline or updating never moves', () => {
    const hosts = (studio: Partial<RemoteHostDevice>) => [
      device({ id: 't', machineId: 't', label: 'Tower' }),
      device({ id: 's', machineId: 's', label: 'Studio', ...studio }),
      device({ id: 'l', machineId: 'l', label: 'Laptop', isOnline: false }),
      device({ id: 'a', machineId: 'a', label: 'Atlas' }),
    ].map((host) => ({ device: host }));
    for (const studio of [{}, { isOnline: false }, { sshLink: 'updating' as const }]) {
      expect(pickableMachineIdsOf(hosts(studio), 'en')).toEqual(['a', 'l', 's', 't']);
    }
  });

  it('reads any iterable, and none gives none', () => {
    expect(pickableMachineIdsOf(new Map([['x', { device: device({ id: 'x' }) }]]).values(), 'en')).toEqual(['x']);
    expect(pickableMachineIdsOf([], 'en')).toEqual([]);
  });
});

describe('machineListMissing', () => {
  it('is true only when a machine was not read yet', () => {
    expect(machineListMissing([])).toBe(false);
    expect(machineListMissing([{ synced: false }])).toBe(true);
    expect(machineListMissing([{ synced: true }])).toBe(false);
    expect(machineListMissing([{ synced: true }, { synced: false }])).toBe(true);
  });
});

describe('directoryPeerOf', () => {
  it('shapes a directory session into a roster row', () => {
    expect(directoryPeerOf(summary(), 'agent-1', identity(), profile())).toEqual({
      sessionId: 'conv-1',
      title: 'Fix the build',
      identity: { users: { id: 'agent-1', display_name: 'Codex 8', gugu_number: 42 } },
      engine: 'claude-code',
      last_active_at: '2026-01-02T03:04:05.000Z',
    });
  });

  it('carries session_archived_at only when it is set', () => {
    const archived = directoryPeerOf(summary(), 'agent-1', identity(), profile({ session_archived_at: '2026-03-01T00:00:00.000Z' }));
    expect(archived.identity.users).toEqual({ id: 'agent-1', display_name: 'Codex 8', gugu_number: 42, session_archived_at: '2026-03-01T00:00:00.000Z' });
    expect(directoryPeerOf(summary(), 'agent-1', identity(), profile({ session_archived_at: null })).identity.users).not.toHaveProperty('session_archived_at');
    expect(directoryPeerOf(summary(), 'agent-1', identity(), profile()).identity.users).not.toHaveProperty('session_archived_at');
  });

  it('keeps an unknown harness and a missing number and time', () => {
    const peer = directoryPeerOf(summary({ harness: 'some-new-harness', lastInteractedAt: null }), 'agent-2', identity({ gugu_number: null }), profile());
    expect(peer.engine).toBe('some-new-harness');
    expect(peer.last_active_at).toBeNull();
    expect(peer.identity.users.gugu_number).toBeNull();
  });
});

describe('projectNameOf', () => {
  it('takes the last path segment, ignoring trailing slashes', () => {
    expect(projectNameOf('/home/me/proj')).toBe('proj');
    expect(projectNameOf('/home/me/proj/')).toBe('proj');
    expect(projectNameOf('/home/me/proj///')).toBe('proj');
    expect(projectNameOf('proj')).toBe('proj');
  });

  it('falls back to the whole path when no segment is left', () => {
    expect(projectNameOf('/')).toBe('/');
    expect(projectNameOf('///')).toBe('///');
    expect(projectNameOf('')).toBe('');
  });

  it('does not split on backslashes', () => {
    expect(projectNameOf('C:\\Users\\me\\proj')).toBe('C:\\Users\\me\\proj');
  });
});

describe('cameBackOnline', () => {
  it('is true only when the previous reading was unreachable and this one is reachable', () => {
    expect(cameBackOnline(undefined, device())).toBe(false);
    expect(cameBackOnline({ device: device({ isOnline: false }) }, device())).toBe(true);
    expect(cameBackOnline({ device: device() }, device())).toBe(false);
    expect(cameBackOnline({ device: device({ isOnline: false }) }, device({ isOnline: false }))).toBe(false);
    expect(cameBackOnline({ device: device() }, device({ isOnline: false }))).toBe(false);
  });

  it('follows reachability, not the online flag alone', () => {
    expect(cameBackOnline({ device: device({ cloudComputer: 'asleep' }) }, device({ cloudComputer: 'awake' }))).toBe(true);
    expect(cameBackOnline({ device: device({ isOnline: false }) }, device({ cloudComputer: 'waking' }))).toBe(false);
    expect(cameBackOnline({ device: device({ isOnline: false }) }, device({ isOnline: false, directTerminal: true }))).toBe(true);
    expect(cameBackOnline({ device: device({ sshLink: 'signInRequired' }) }, device())).toBe(true);
  });
});

describe('homeDirsWithout', () => {
  it('drops one machine and leaves the input as it was', () => {
    const homeDirs = { a: '/home/a', b: '/home/b' };
    expect(homeDirsWithout(homeDirs, 'a')).toEqual({ b: '/home/b' });
    expect(homeDirs).toEqual({ a: '/home/a', b: '/home/b' });
  });

  it('gives a copy when the machine is not there', () => {
    const homeDirs = { a: '/home/a' };
    const rest = homeDirsWithout(homeDirs, 'z');
    expect(rest).toEqual({ a: '/home/a' });
    expect(rest).not.toBe(homeDirs);
  });
});

describe('linkNeedsReopen', () => {
  const client = (state: 'open' | 'closed' | 'connecting', appVersion: string | null) => ({
    state: () => state,
    hello: () => ({ protocol: 3, appVersion }),
  });

  it('reopens a closed link unless this desktop is too old for the peer', () => {
    expect(linkNeedsReopen(device(), 'closed', client('closed', null))).toBe(true);
    expect(linkNeedsReopen(device({ notices: [{ kind: 'desktop-too-old' }] }), 'closed', client('closed', null))).toBe(false);
  });

  it('a connecting link is reopened only for a machine that just came back', () => {
    expect(linkNeedsReopen(device(), 'connecting', client('connecting', null), true)).toBe(true);
    expect(linkNeedsReopen(device(), 'connecting', client('connecting', null))).toBe(false);
  });

  it('an open too-old link is reopened only when both versions are known and differ', () => {
    expect(linkNeedsReopen(device({ version: '0.2.53' }), 'tooOld', client('open', '0.2.52'))).toBe(true);
    expect(linkNeedsReopen(device({ version: '0.2.52' }), 'tooOld', client('open', '0.2.52'))).toBe(false);
    expect(linkNeedsReopen(device({ version: null }), 'tooOld', client('open', '0.2.52'))).toBe(false);
    expect(linkNeedsReopen(device({ version: '0.2.53' }), 'tooOld', client('open', null))).toBe(false);
    expect(linkNeedsReopen(device({ version: '0.2.53' }), 'open', client('open', '0.2.52'))).toBe(false);
  });
});

describe('dialsAfter', () => {
  it('counts each step into connecting, and resets when open or unreachable', () => {
    expect(dialsAfter(0, null, 'connecting')).toBe(1);
    expect(dialsAfter(1, 'connecting', 'connecting')).toBe(1);
    expect(dialsAfter(1, 'connecting', 'closed')).toBe(1);
    expect(dialsAfter(1, 'closed', 'connecting')).toBe(2);
    expect(dialsAfter(2, 'connecting', 'open')).toBe(0);
    expect(dialsAfter(2, 'closed', 'connecting', false)).toBe(0);
  });
});

describe('machineConnectionState', () => {
  const NOW = Date.parse('2026-12-07T14:45:33Z');
  const state = (input: Parameters<typeof machineConnectionState>[0], wake: Parameters<typeof machineConnectionState>[1] = null) =>
    machineConnectionState(input, wake, NOW);

  it('reads the link and whether the list was read', () => {
    expect(state({ device: device(), link: 'open', synced: true })).toBe('connected');
    expect(state({ device: device(), link: 'connecting', synced: false })).toBe('connecting');
    expect(state({ device: device(), link: 'closed', synced: true })).toBe('reconnecting');
    expect(state({ device: device({ isOnline: false }), link: 'closed', synced: true })).toBe('offline');
    expect(state({ device: device({ linkUnknown: true }), link: 'closed', synced: true })).toBe('connecting');
  });

  it('a version mismatch is outdated unless the SSH link says more', () => {
    expect(state({ device: device(), link: 'tooOld', synced: true })).toBe('outdated');
    expect(state({ device: device({ notices: [{ kind: 'server-too-old' }] }), link: 'open', synced: true })).toBe('outdated');
    expect(state({ device: device({ sshLink: 'updating' }), link: 'tooOld', synced: true })).toBe('updating');
  });

  it('a machine updating itself says so while its version does not match, as an SSH machine does', () => {
    const update = (state: 'downloading' | 'switching' | 'ready' | 'failed') => ({ serverUpdate: { state, version: '2' } });
    expect(state({ device: device(update('downloading')), link: 'tooOld', synced: true })).toBe('updating');
    expect(state({ device: device({ ...update('switching'), notices: [{ kind: 'server-too-old' }] }), link: 'open', synced: true })).toBe('updating');
    expect(state({ device: device(update('failed')), link: 'tooOld', synced: true })).toBe('update-failed');
    expect(state({ device: device(update('ready')), link: 'tooOld', synced: true })).toBe('outdated');
    // Its update cannot fix this desktop being the older side; an update of a matching machine is not a blocker.
    expect(state({ device: device({ ...update('downloading'), notices: [{ kind: 'desktop-too-old' }] }), link: 'open', synced: true })).toBe('outdated');
    expect(state({ device: device(update('downloading')), link: 'open', synced: true })).toBe('connected');
  });

  it('a machine switching to its new version reads updating while its line is down, for as long as the report holds', () => {
    const seen = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();
    const switching = (extra: Partial<RemoteHostDevice> = {}) =>
      device({ isOnline: false, lastSeenAt: seen(1), serverUpdate: { state: 'switching', version: '2' }, ...extra });
    // The row says offline (it went down on purpose to switch) and the line dropped: ❌ "offline".
    expect(state({ device: switching(), link: 'closed', synced: true })).toBe('updating');
    expect(state({ device: switching({ isOnline: true }), link: 'connecting', synced: true })).toBe('updating');
    expect(state({ device: switching({ isOnline: true }), link: 'open', synced: true })).toBe('connected');
    // Downloading is done by a machine that is still up: a dropped line then is not the update.
    expect(state({ device: switching({ serverUpdate: { state: 'downloading', version: '2' } }), link: 'closed', synced: true })).toBe('offline');
    // It died mid-switch: once the server would no longer report it (10 min from its last heartbeat), plain offline.
    expect(state({ device: switching({ lastSeenAt: seen(10 * 60) }), link: 'closed', synced: true })).toBe('updating');
    expect(state({ device: switching({ lastSeenAt: seen(10 * 60 + 1) }), link: 'closed', synced: true })).toBe('offline');
    expect(state({ device: switching({ sshLink: 'unreachable' }), link: 'closed', synced: true })).not.toBe('updating');
  });

  it('applies the wake state only to a cloud computer', () => {
    expect(state({ device: device({ cloudComputer: 'asleep' }), link: 'closed', synced: false })).toBe('asleep');
    expect(state({ device: device({ cloudComputer: 'asleep' }), link: 'closed', synced: false }, 'waking')).toBe('waking');
    expect(state({ device: device({ cloudComputer: 'asleep' }), link: 'closed', synced: false }, 'failed')).toBe('wake-failed');
    expect(state({ device: device(), link: 'open', synced: true }, 'failed')).toBe('connected');
  });
});
