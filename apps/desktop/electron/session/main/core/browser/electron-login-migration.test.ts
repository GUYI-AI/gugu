import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_ISOLATED_PROFILE_ID, browserPartitionForProfile, browserProfilePartition } from '@shared/browser';
import type { ElectronStoredCookie } from './browser-cookie-mapping';
import { ELECTRON_LOGINS_MIGRATED, electronLoginMigration } from './electron-login-migration';
import type { ProfileHost, StandaloneHostCommand } from './standalone-browser-pool';

const work = browserProfilePartition('work');
let root: string;
let partitionsDir: string;
let directory: string;

function oldPartition(partition: string) {
  mkdirSync(path.join(partitionsDir, partition.slice('persist:'.length)), { recursive: true });
}

/** A Chrome profile behind its page connection: cookies it already has, what was written, and which to refuse. */
function chrome(present: Array<{ name: string; domain: string; path: string }> = [], refuse = new Set<string>()) {
  const written: Array<Record<string, unknown>> = [];
  const command = vi.fn<StandaloneHostCommand>(async (method, params) => {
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
  const readCookies = vi.fn(async () => { if (cookies instanceof Error) throw cookies; return cookies; });
  return { run: electronLoginMigration({ partitionsDir, readCookies, log }), readCookies, log };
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
    const { run, log } = migration([sid, host, { name: 'nodomain', value: 'x', session: true, sameSite: 'unspecified' }]);
    await run({ partition: work, directory, withHost: browser.withHost });
    expect(browser.written).toEqual([
      { url: 'https://example.com/', name: 'sid', value: 'a', domain: 'example.com', path: '/', secure: true, httpOnly: true, expires: 4_000_000_000, sameSite: 'Lax' },
      { url: 'http://app.example.org/', name: 'host', value: 'b', path: '/', secure: false, httpOnly: false },
    ]);
    expect(JSON.parse(readFileSync(path.join(directory, ELECTRON_LOGINS_MIGRATED), 'utf8'))).toMatchObject({ read: 3, unmapped: 1, written: 2, skipped: 0, kept: 0 });
    expect(log.warn).not.toHaveBeenCalled();
    expect(existsSync(path.join(partitionsDir, work.slice('persist:'.length)))).toBe(true);
  });

  it('runs once: a marked profile is neither read nor started again', async () => {
    oldPartition(work);
    const first = migration([sid]);
    await first.run({ partition: work, directory, withHost: chrome().withHost });
    const again = migration([sid]);
    const browser = chrome();
    await again.run({ partition: work, directory, withHost: browser.withHost });
    expect(again.readCookies).not.toHaveBeenCalled();
    expect(browser.withHost).not.toHaveBeenCalled();
  });

  it('leaves isolated and old per-tab partitions alone', async () => {
    const isolated = browserPartitionForProfile({ browserId: 'b', projectId: 'p', workspaceId: 'w', sessionId: 's' }, BROWSER_ISOLATED_PROFILE_ID);
    for (const partition of [isolated, 'persist:gugu-browser-3f2a']) {
      oldPartition(partition);
      const browser = chrome();
      const { run, readCookies } = migration([sid]);
      await run({ partition, directory, withHost: browser.withHost });
      expect(readCookies).not.toHaveBeenCalled();
      expect(browser.withHost).not.toHaveBeenCalled();
    }
    expect(existsSync(path.join(directory, ELECTRON_LOGINS_MIGRATED))).toBe(false);
  });

  it('keeps what the Chrome profile already has, and counts what Chrome refuses as skipped', async () => {
    oldPartition(work);
    const browser = chrome([{ name: 'sid', domain: '.example.com', path: '/' }], new Set(['host']));
    const { run } = migration([sid, host]);
    await run({ partition: work, directory, withHost: browser.withHost });
    expect(browser.written).toEqual([]);
    expect(JSON.parse(readFileSync(path.join(directory, ELECTRON_LOGINS_MIGRATED), 'utf8'))).toMatchObject({ written: 0, kept: 1, skipped: 1 });
  });

  it('does nothing for a profile the built-in browser never had', async () => {
    const browser = chrome();
    const { run, readCookies } = migration([sid]);
    await run({ partition: work, directory, withHost: browser.withHost });
    expect(readCookies).not.toHaveBeenCalled();
    expect(existsSync(path.join(directory, ELECTRON_LOGINS_MIGRATED))).toBe(false);
  });

  it('logs a failure and leaves no marker, so the next open tries again', async () => {
    oldPartition(work);
    const { run, log } = migration(new Error('partition locked'));
    await run({ partition: work, directory, withHost: chrome().withHost });
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('runs again'), expect.objectContaining({ partition: work }));
    expect(existsSync(path.join(directory, ELECTRON_LOGINS_MIGRATED))).toBe(false);
  });
});
