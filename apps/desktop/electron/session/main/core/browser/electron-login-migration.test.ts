import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_ISOLATED_PROFILE_ID, browserPartitionForProfile, browserProfilePartition } from '@shared/browser';
import type { ElectronStoredCookie } from './browser-cookie-mapping';
import { clearOldElectronPartition } from './browser-partition-cleanup';
import { ELECTRON_LOGINS_MIGRATED, electronCookieStorePath, electronLoginMigration } from './electron-login-migration';
import type { ProfileHost, StandaloneHostCommand } from './standalone-browser-pool';

/** Electron's cookie jar per partition, as `session.fromPartition(...).cookies.get({})` and `clearData` see it. */
const jars = vi.hoisted(() => new Map<string, unknown[]>());
vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent' },
  session: { fromPartition: (partition: string) => ({ clearData: async () => { jars.set(partition, []); } }) },
}));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const work = browserProfilePartition('work');
let root: string;
let partitionsDir: string;
let directory: string;

/** An old Electron partition as Electron 45 leaves it: its directory and its cookie store, with these partitioned rows. */
function oldPartition(partition: string, store: Array<{ host: string; name: string; topFrame: string }> | 'no store' | 'no partition column' = []) {
  const dir = path.join(partitionsDir, partition.slice('persist:'.length));
  mkdirSync(dir, { recursive: true });
  if (store === 'no store') return;
  const file = electronCookieStorePath(dir);
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(store === 'no partition column'
    ? 'CREATE TABLE cookies (host_key TEXT, name TEXT, path TEXT, encrypted_value BLOB)'
    : "CREATE TABLE cookies (host_key TEXT, top_frame_site_key TEXT NOT NULL DEFAULT '', name TEXT, path TEXT, encrypted_value BLOB)");
  if (Array.isArray(store)) {
    const insert = db.prepare("INSERT INTO cookies (host_key, top_frame_site_key, name, path) VALUES (?, ?, ?, '/')");
    for (const row of store) insert.run(row.host, row.topFrame, row.name);
  }
  db.close();
}

/** A Chrome profile behind its page connection: cookies it already has, what was written, and which to refuse. */
function chrome(present: Array<{ name: string; domain: string; path: string }> = [], refuse = new Set<string>(), cookieKeys: number | 'deciding' = 1) {
  const written: Array<Record<string, unknown>> = [];
  const command = vi.fn<StandaloneHostCommand>(async (method, params) => {
    if (method === 'Browser.getHistogram' && cookieKeys === 'deciding') throw new Error('Cannot find histogram');
    if (method === 'Browser.getHistogram') return { histogram: { name: 'OSCrypt.EncryptorKeyCount.Available', sum: cookieKeys, count: 1 } };
    if (method === 'Network.getCookies') return { cookies: present };
    if (method === 'Network.setCookies') {
      const [cookie] = (params as { cookies: Array<Record<string, unknown>> }).cookies;
      if (refuse.has(String(cookie!.name))) throw new Error('Invalid cookie fields');
      written.push(cookie!);
      return {};
    }
    throw new Error(`unexpected ${method}`);
  });
  const withHost = vi.fn<ProfileHost>(async operation => { await operation(command); });
  return { withHost, command, written };
}

function migration(cookies: ElectronStoredCookie[] | Error) {
  const log = { info: vi.fn(), warn: vi.fn() };
  const report = vi.fn();
  const readCookies = vi.fn(async () => { if (cookies instanceof Error) throw cookies; return cookies; });
  return { run: electronLoginMigration({ partitionsDir, readCookies, report, log }), readCookies, report, log };
}

const sid: ElectronStoredCookie = { name: 'sid', value: 'a', domain: '.example.com', path: '/', secure: true, httpOnly: true, session: false, expirationDate: 4_000_000_000, sameSite: 'lax' };
const host: ElectronStoredCookie = { name: 'host', value: 'b', domain: 'app.example.org', hostOnly: true, path: '/', session: true, sameSite: 'unspecified' };

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'gugu-login-migration-'));
  partitionsDir = path.join(root, 'Partitions');
  directory = path.join(root, 'StandaloneBrowserProfiles', 'abcdef0123456789');
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('Electron logins move into the standalone profile once', () => {
  it('copies a named profile\'s cookies through the shared mapping and marks the profile', async () => {
    oldPartition(work);
    const browser = chrome();
    const { run, log, report } = migration([sid, host, { name: 'nodomain', value: 'x', session: true, sameSite: 'unspecified' }]);
    await run({ partition: work, browserId: 'tab-1', directory, withHost: browser.withHost });
    expect(browser.written).toEqual([
      { url: 'https://example.com/', name: 'sid', value: 'a', domain: '.example.com', path: '/', secure: true, httpOnly: true, expires: 4_000_000_000, sameSite: 'Lax' },
      { url: 'http://app.example.org/', name: 'host', value: 'b', path: '/', secure: false, httpOnly: false },
    ]);
    expect(JSON.parse(readFileSync(path.join(directory, ELECTRON_LOGINS_MIGRATED), 'utf8'))).toMatchObject({ read: 3, unmapped: 1, written: 2, skipped: 0, kept: 0 });
    expect(log.warn).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith('tab-1', { outcome: 'skipped', skipped: 1, written: 2 });
    expect(existsSync(path.join(partitionsDir, work.slice('persist:'.length)))).toBe(true);
  });

  it('reports nothing when every cookie came over', async () => {
    oldPartition(work);
    const { run, report } = migration([sid, host]);
    await run({ partition: work, browserId: 'tab-1', directory, withHost: chrome().withHost });
    expect(report).not.toHaveBeenCalled();
  });

  it('skips partitioned (CHIPS) cookies, found in the old cookie store, and counts them', async () => {
    oldPartition(work, [
      { host: '.example.com', name: 'sid', topFrame: '' },
      { host: 'app.example.org', name: 'host', topFrame: 'https://embedder.test' },
    ]);
    const browser = chrome();
    const { run, report } = migration([sid, host]);
    await run({ partition: work, browserId: 'tab-1', directory, withHost: browser.withHost });
    expect(browser.written.map(cookie => cookie.name)).toEqual(['sid']);
    expect(JSON.parse(readFileSync(path.join(directory, ELECTRON_LOGINS_MIGRATED), 'utf8'))).toMatchObject({ read: 2, unmapped: 1, written: 1 });
    expect(report).toHaveBeenCalledWith('tab-1', { outcome: 'skipped', skipped: 1, written: 1 });
  });

  it('after the person clears the profile\'s data, its first open brings nothing back', async () => {
    oldPartition(work);
    jars.set(work, [sid, host]);
    await clearOldElectronPartition(work, 'cookies', partitionsDir);
    const browser = chrome();
    const log = { info: vi.fn(), warn: vi.fn() };
    const run = electronLoginMigration({ partitionsDir, readCookies: async partition => (jars.get(partition) ?? []) as ElectronStoredCookie[], report: vi.fn(), log });
    await run({ partition: work, browserId: 'tab-1', directory, withHost: browser.withHost });
    expect(browser.written).toEqual([]);
  });

  it('runs once: a marked profile is neither read nor started again', async () => {
    oldPartition(work);
    const first = migration([sid]);
    await first.run({ partition: work, browserId: 'tab-1', directory, withHost: chrome().withHost });
    const again = migration([sid]);
    const browser = chrome();
    await again.run({ partition: work, browserId: 'tab-1', directory, withHost: browser.withHost });
    expect(again.readCookies).not.toHaveBeenCalled();
    expect(browser.withHost).not.toHaveBeenCalled();
  });

  it('leaves isolated and old per-tab partitions alone', async () => {
    const isolated = browserPartitionForProfile({ browserId: 'b', projectId: 'p', workspaceId: 'w', sessionId: 's' }, BROWSER_ISOLATED_PROFILE_ID);
    for (const partition of [isolated, 'persist:gugu-browser-3f2a']) {
      oldPartition(partition);
      const browser = chrome();
      const { run, readCookies } = migration([sid]);
      await run({ partition, browserId: 'tab-1', directory, withHost: browser.withHost });
      expect(readCookies).not.toHaveBeenCalled();
      expect(browser.withHost).not.toHaveBeenCalled();
    }
    expect(existsSync(path.join(directory, ELECTRON_LOGINS_MIGRATED))).toBe(false);
  });

  it('keeps what the Chrome profile already has, and counts what Chrome refuses as skipped', async () => {
    oldPartition(work);
    const browser = chrome([{ name: 'sid', domain: '.example.com', path: '/' }], new Set(['host']));
    const { run } = migration([sid, host]);
    await run({ partition: work, browserId: 'tab-1', directory, withHost: browser.withHost });
    expect(browser.written).toEqual([]);
    expect(JSON.parse(readFileSync(path.join(directory, ELECTRON_LOGINS_MIGRATED), 'utf8'))).toMatchObject({ written: 0, kept: 1, skipped: 1 });
  });

  it('does nothing for a profile the built-in browser never had', async () => {
    const browser = chrome();
    const { run, readCookies } = migration([sid]);
    await run({ partition: work, browserId: 'tab-1', directory, withHost: browser.withHost });
    expect(readCookies).not.toHaveBeenCalled();
    expect(existsSync(path.join(directory, ELECTRON_LOGINS_MIGRATED))).toBe(false);
  });

  it('fails loudly when Electron read cookies but its store is not where Electron 45 keeps it, or cannot say what is partitioned', async () => {
    for (const store of ['no store', 'no partition column'] as const) {
      rmSync(partitionsDir, { recursive: true, force: true });
      oldPartition(work, store);
      const browser = chrome();
      const { run, report, log } = migration([sid]);
      await run({ partition: work, browserId: 'tab-1', directory, withHost: browser.withHost });
      expect(browser.written).toEqual([]);
      expect(report).toHaveBeenCalledWith('tab-1', { outcome: 'failed' });
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('runs again'), expect.objectContaining({ error: expect.stringMatching(/cookie store/) }));
      expect(existsSync(path.join(directory, ELECTRON_LOGINS_MIGRATED))).toBe(false);
    }
  });

  it('finds the store per platform, one place each (Electron 45: Linux measured, Windows moves it into Network/)', () => {
    expect(electronCookieStorePath('/u/Partitions/p', 'linux')).toBe(path.join('/u/Partitions/p', 'Cookies'));
    expect(electronCookieStorePath('/u/Partitions/p', 'darwin')).toBe(path.join('/u/Partitions/p', 'Cookies'));
    expect(electronCookieStorePath('/u/Partitions/p', 'win32')).toBe(path.join('/u/Partitions/p', 'Network', 'Cookies'));
  });

  it('writes nothing when Chrome has no cookie key (keychain locked or refused), and runs again at the next open', async () => {
    oldPartition(work);
    const browser = chrome([], new Set(), 0);
    const { run, report, log } = migration([sid]);
    await run({ partition: work, browserId: 'tab-1', directory, withHost: browser.withHost });
    expect(browser.written).toEqual([]);
    expect(report).toHaveBeenCalledWith('tab-1', { outcome: 'failed' });
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('runs again'), expect.objectContaining({ error: expect.stringMatching(/no key/) }));
    expect(existsSync(path.join(directory, ELECTRON_LOGINS_MIGRATED))).toBe(false);
  });

  it('waits 15 seconds at most for Chrome to decide (the first tab waits on it), then fails and runs again at the next open', async () => {
    oldPartition(work);
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    try {
      const deciding = chrome([], new Set(), 'deciding');
      const first = migration([sid]);
      const running = first.run({ partition: work, browserId: 'tab-1', directory, withHost: deciding.withHost });
      await vi.advanceTimersByTimeAsync(14_000);
      expect(first.report).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      await running;
      expect(first.report).toHaveBeenCalledWith('tab-1', { outcome: 'failed' });
      expect(first.log.warn).toHaveBeenCalledWith(expect.stringContaining('runs again'), expect.objectContaining({ error: expect.stringMatching(/never appeared/) }));
      // One host for the whole wait: the migration never restarts Chrome, so it adds no keychain dialog of its own.
      expect(deciding.withHost).toHaveBeenCalledOnce();
      expect(new Set(deciding.command.mock.calls.map(([method]) => method))).toEqual(new Set(['Browser.getHistogram']));
      expect(existsSync(path.join(directory, ELECTRON_LOGINS_MIGRATED))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    const decided = chrome();
    const next = migration([sid]);
    await next.run({ partition: work, browserId: 'tab-2', directory, withHost: decided.withHost });
    expect(decided.written.map(cookie => cookie.name)).toEqual(['sid']);
    expect(existsSync(path.join(directory, ELECTRON_LOGINS_MIGRATED))).toBe(true);
  });

  it('logs and reports a failure and leaves no marker, so the next open tries again', async () => {
    oldPartition(work);
    const { run, log, report } = migration(new Error('partition locked'));
    await run({ partition: work, browserId: 'tab-1', directory, withHost: chrome().withHost });
    expect(report).toHaveBeenCalledWith('tab-1', { outcome: 'failed' });
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('runs again'), expect.objectContaining({ partition: work }));
    expect(existsSync(path.join(directory, ELECTRON_LOGINS_MIGRATED))).toBe(false);
  });
});
