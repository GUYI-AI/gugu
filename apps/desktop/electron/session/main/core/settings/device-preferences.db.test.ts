import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ db: undefined as AppDb | undefined, errors: [] as unknown[][], userData: '', sessionDir: '/data/accounts/A' }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataDir: () => h.sessionDir, sessionDataAccountId: () => 'A' }));
vi.mock('@main/db/client', () => ({ get db() { if (!h.db) throw new Error('fixture not open'); return h.db; } }));
vi.mock('@main/core/agents/plugin-registry', () => ({ isValidProviderId: () => true }));
vi.mock('electron', () => ({ app: { getPath: () => h.userData } }));
vi.mock('@main/lib/logger', () => ({ log: { error: (...args: unknown[]) => h.errors.push(args), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
import { answerDevicePreferences, devicePreferencesNow, onDevicePreferencesChanged, writeDevicePreferences } from './device-preferences';
import { DEVICE_PREFERENCES_FACTORY } from '../../../../../shared/device-preferences';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let fixture: Awaited<ReturnType<typeof openFixture>>;
afterEach(() => { fixture?.close(); h.db = undefined; h.errors.length = 0; });

async function open(kind: 'empty' = 'empty'): Promise<void> {
  fixture = await openFixture(kind); h.db = fixture.db;
  h.userData = mkdtempSync(join(tmpdir(), 'gugu-device-preferences-'));
}
const recordFile = () => join(h.userData, 'device-preferences.json');
const row = () => existsSync(recordFile()) ? (JSON.parse(readFileSync(recordFile(), 'utf8')) as { devicePreferences?: unknown }).devicePreferences : undefined;
const dbRow = (key: string) => (fixture.sqlite.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;

describe('the first-frame answer moves the old localStorage keys into main once', () => {
  it('adopts the old values, tells the host, and settles every key', async () => {
    await open();
    const told: unknown[] = [];
    const stop = onDevicePreferencesChanged((preferences) => told.push(preferences));
    const answer = answerDevicePreferences({ theme: 'dark', sidebarTint: 'true', trayBadge: 'false', chatNotifications: '{"messages":false}' });
    stop();
    const expected = { ...DEVICE_PREFERENCES_FACTORY, theme: 'dark', sidebarTint: true, trayBadge: false, chatMessages: false };
    expect(answer.devicePreferences).toEqual(expected);
    expect(answer.settled.sort()).toEqual(['chatNotifications', 'sidebarTint', 'theme', 'trayBadge']);
    expect(told).toEqual([expected]);
    expect(devicePreferencesNow().theme).toBe('dark');
  });

  it('a start after the move: nothing sent, nothing written, the stored value answered', async () => {
    await open();
    answerDevicePreferences({ locale: 'en-US' });
    const before = readFileSync(recordFile(), 'utf8');
    const answer = answerDevicePreferences({});
    expect(answer).toEqual({ devicePreferences: { ...DEVICE_PREFERENCES_FACTORY, locale: 'en-US' }, settled: [] });
    expect(readFileSync(recordFile(), 'utf8')).toBe(before);
  });

  it('runs once: keys that come again after the move (their deletion never reached the disk) are deleted, not read', async () => {
    await open();
    answerDevicePreferences({ theme: 'dark' });
    // Since the move the person picked light (the factory value: no field stored), then the app was killed.
    writeDevicePreferences(DEVICE_PREFERENCES_FACTORY);
    const answer = answerDevicePreferences({ theme: 'dark' });
    expect(answer).toEqual({ devicePreferences: DEVICE_PREFERENCES_FACTORY, settled: ['theme'] });
  });

  it("main's own value wins over a leftover key", async () => {
    await open();
    writeDevicePreferences({ ...DEVICE_PREFERENCES_FACTORY, theme: 'system' });
    const answer = answerDevicePreferences({ theme: 'dark' });
    expect(answer.devicePreferences.theme).toBe('system');
    expect(answer.settled).toEqual(['theme']);
  });

  it('an unreadable old value is said, dropped, and leaves the setting as it was', async () => {
    await open();
    const answer = answerDevicePreferences({ theme: 'sepia', chatNotifications: '{broken' });
    expect(answer.devicePreferences).toEqual(DEVICE_PREFERENCES_FACTORY);
    expect(answer.settled.sort()).toEqual(['chatNotifications', 'theme']);
    expect(h.errors.map(([message, fields]) => [message, (fields as { name: string }).name]).sort()).toEqual([
      [expect.stringContaining('unreadable'), 'chatNotifications'],
      [expect.stringContaining('unreadable'), 'theme'],
    ]);
    expect(row()).toBeUndefined();
  });

  it("lives in this computer's file, not in the account's session database", async () => {
    await open();
    writeDevicePreferences({ ...DEVICE_PREFERENCES_FACTORY, theme: 'dark' });
    expect(row()).toEqual({ theme: 'dark' });
    expect(dbRow('devicePreferences')).toBeUndefined();
  });

  it('a computer that kept them in the session database adopts them once and deletes them there', async () => {
    await open();
    fixture.sqlite.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('devicePreferences', JSON.stringify({ theme: 'dark' }));
    fixture.sqlite.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('migration.device-preferences-localstorage-v1', '2026-12-01T00:00:00.000Z');
    // The old keys were moved before: a leftover key is settled, not read.
    expect(answerDevicePreferences({ theme: 'light' })).toEqual({ devicePreferences: { ...DEVICE_PREFERENCES_FACTORY, theme: 'dark' }, settled: ['theme'] });
    expect(row()).toEqual({ theme: 'dark' });
    expect(dbRow('devicePreferences')).toBeUndefined();
    expect(dbRow('migration.device-preferences-localstorage-v1')).toBeUndefined();
  });

  it('a Gugu server never opens the file: it reads the factory values and refuses a write', async () => {
    await open();
    fixture.sqlite.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('devicePreferences', JSON.stringify({ theme: 'dark' }));
    vi.stubEnv('GUGU_SERVER_MODE', '1');
    vi.stubEnv('GUGU_DEVICE_KIND', 'server');
    try {
      expect(devicePreferencesNow()).toEqual(DEVICE_PREFERENCES_FACTORY);
      expect(() => writeDevicePreferences({ ...DEVICE_PREFERENCES_FACTORY, theme: 'dark' })).toThrow('no device preferences');
      expect(existsSync(recordFile())).toBe(false);
      // Nothing adopted either: the window's own first read still finds the old row.
      expect(dbRow('devicePreferences')).toBe(JSON.stringify({ theme: 'dark' }));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a record that cannot be written throws (the caller answers null and the keys stay)', async () => {
    await open();
    const good = h.userData;
    h.userData = join(good, 'a-file', 'below');
    writeFileSync(join(good, 'a-file'), '');
    expect(() => answerDevicePreferences({ theme: 'dark' })).toThrow();
    // Nothing recorded: the next start moves the keys again.
    h.userData = good;
    expect(answerDevicePreferences({ theme: 'dark' }).devicePreferences.theme).toBe('dark');
  });

  it('the page\'s write keeps what differs from the factory values, tells the host, and answers what is stored', async () => {
    await open();
    const told: string[] = [];
    const stop = onDevicePreferencesChanged(({ theme }) => told.push(theme));
    expect(writeDevicePreferences({ ...DEVICE_PREFERENCES_FACTORY, theme: 'dark', chatSound: false })).toEqual({ ...DEVICE_PREFERENCES_FACTORY, theme: 'dark', chatSound: false });
    expect(row()).toEqual({ theme: 'dark', chatSound: false });
    writeDevicePreferences(DEVICE_PREFERENCES_FACTORY);
    stop();
    expect(row()).toBeUndefined();
    expect(told).toEqual(['dark', 'light']);
    expect(() => writeDevicePreferences({ ...DEVICE_PREFERENCES_FACTORY, theme: 'sepia' })).toThrow();
  });
});
