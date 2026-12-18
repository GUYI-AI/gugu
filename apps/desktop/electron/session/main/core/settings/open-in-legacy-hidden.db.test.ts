import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!h.db) throw new Error('fixture not open'); return h.db; } }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataDir: () => '/data/accounts/A', sessionDataAccountId: () => 'A' }));
vi.mock('@main/core/agents/plugin-registry', () => ({ isValidProviderId: () => true }));
// Device preferences are read from this computer's record (device-preferences-record.ts).
vi.mock('electron', async () => {
  const { mkdtempSync } = await import('node:fs'); const { join } = await import('node:path'); const { tmpdir } = await import('node:os');
  const userData = mkdtempSync(join(tmpdir(), 'gugu-machine-'));
  return { app: { getPath: () => userData } };
});
import { SettingsStore } from './settings-service';

let fixture: Awaited<ReturnType<typeof openFixture>>;
afterEach(() => { fixture?.close(); h.db = undefined; });

const stored = () =>
  (fixture.sqlite.prepare('SELECT value FROM app_settings WHERE key = ?').get('openIn') as { value: string } | undefined)?.value;

// The removed Tools card stored `{"hidden":[...]}` in the openIn row; nothing reads it now.
describe('openIn written by the removed Tools card', () => {
  it('reads without error, and remembering the last program drops the hidden list', async () => {
    fixture = await openFixture('empty'); h.db = fixture.db;
    fixture.sqlite.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('openIn', JSON.stringify({ hidden: ['xcode'] }));
    const settings = new SettingsStore();
    await settings.initialize();

    expect((await settings.get('openIn')).default).toBe('finder');
    // What AppService.rememberOpenIn writes: the value it read, with the program just used.
    await settings.update('openIn', { ...(await settings.get('openIn')), default: 'antigravity' });
    expect(JSON.parse(stored()!)).toEqual({ default: 'antigravity' });
    expect(await settings.get('openIn')).toEqual({ default: 'antigravity' });
  });
});
