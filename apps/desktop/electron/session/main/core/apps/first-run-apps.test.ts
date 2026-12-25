import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' } }));
vi.mock('./apps-root', () => ({ appsService: () => null }));

const { firstRunAtBoot, withoutRetired } = await import('./first-run-apps');
const { firstRunRunner } = await import('@shared/extensions/first-run');

// 复评 10-16: first-run at boot belongs to the desktop and 咕咕 server (both boot with `browserFeatures`). The web build's
// headless host reads the desktop's own profile — before this it started a go on the desktop's record. bootSessionHostCore
// calls `noteProfile` first thing and `start` once the Apps are up; both go through this one gate.
function steps() {
  return { note: vi.fn(), start: vi.fn(async () => undefined) };
}

describe('first-run at boot (firstRunAtBoot)', () => {
  it('the desktop and 咕咕 server: the profile is noted, and the go started', () => {
    const s = steps();
    const firstRun = firstRunAtBoot(true, s);
    firstRun.noteProfile('/profile');
    firstRun.start();
    expect(s.note).toHaveBeenCalledWith('/profile');
    expect(s.start).toHaveBeenCalledTimes(1);
  });

  it("the web build's headless host: neither — first-run is the desktop's", () => {
    const s = steps();
    const firstRun = firstRunAtBoot(false, s);
    firstRun.noteProfile('/profile');
    firstRun.start();
    expect(s.note).not.toHaveBeenCalled();
    expect(s.start).not.toHaveBeenCalled();
  });

  it('a profile that cannot be noted is said in the log; the boot goes on', () => {
    const s = { note: vi.fn(() => { throw new Error('first-run-apps.json is malformed'); }), start: vi.fn(async () => undefined) };
    expect(() => firstRunAtBoot(true, s).noteProfile('/profile')).not.toThrow();
  });
});

describe('a set noted with a retired App (withoutRetired)', () => {
  it('drops Browser Use from a pending set, so the rest can finish it', () => {
    expect(withoutRetired({ state: 'pending', apps: ['browser-use', 'computer-use'], installed: ['computer-use'] })).toEqual({
      state: 'pending',
      apps: ['computer-use'],
      installed: ['computer-use'],
    });
  });

  it('leaves other records alone', () => {
    expect(withoutRetired({ state: 'pending' })).toEqual({ state: 'pending' });
    expect(withoutRetired({ state: 'existing' })).toEqual({ state: 'existing' });
  });
});

describe('a set with an App the account may not use', () => {
  it('leaves it for later without fetching it, and puts it in once it may be used', async () => {
    let record: import('@shared/extensions/first-run').FirstRunRecord = { state: 'pending' };
    const refused = new Set(['board']);
    const here = new Set<string>();
    const install = vi.fn(async (id: string) => void here.add(id));
    const warn = vi.fn();
    const offer = (id: string) => ({ manifest: { id } as never, version: '1.0.0', firstRun: true });
    const runner = firstRunRunner({
      record: async () => record,
      save: async (next) => { record = next; },
      offers: async () => [offer('notes'), offer('board')],
      here: async () => [...here],
      usable: () => true,
      withheld: (id) => refused.has(id),
      install,
      arriving: () => {},
      now: () => 'now',
      warn,
    });
    await runner.run();
    expect(install.mock.calls.map(([id]) => id)).toEqual(['notes']);
    expect(warn).not.toHaveBeenCalled();
    // Still of the set: named when it was first read, not dropped.
    expect(record).toEqual({ state: 'pending', apps: ['notes', 'board'], installed: ['notes'] });

    refused.clear();
    await runner.run();
    expect(install.mock.calls.map(([id]) => id)).toEqual(['notes', 'board']);
    expect(record).toEqual({ state: 'done', at: 'now' });
  });
});
