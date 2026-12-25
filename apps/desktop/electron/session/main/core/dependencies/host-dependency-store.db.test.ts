import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ db: undefined as AppDb | undefined, userData: '', sessionDir: '/data/accounts/A' }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataDir: () => h.sessionDir, sessionDataAccountId: () => 'A' }));
vi.mock('@main/db/client', () => ({ get db() { if (!h.db) throw new Error('fixture not open'); return h.db; } }));
vi.mock('electron', () => ({ app: { getPath: () => h.userData } }));
import { hostDependencyStore } from './host-dependency-store';

let fixture: Awaited<ReturnType<typeof openFixture>>;
afterEach(() => { fixture?.close(); h.db = undefined; h.sessionDir = '/data/accounts/A'; });

async function open() {
  fixture = await openFixture('empty'); h.db = fixture.db;
  h.userData = mkdtempSync(join(tmpdir(), 'gugu-host-dependencies-'));
}
const file = () => join(h.userData, 'host-dependencies.json');
const kvRow = (key: string) => (fixture.sqlite.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value;

describe("what is installed on this computer is kept in this computer's record", () => {
  it('writes the choice and the install record to the file, not to the session database', async () => {
    await open();
    await hostDependencyStore.setSelection('local', 'claude', { kind: 'path', path: '/opt/claude' });
    await hostDependencyStore.setInstallRecord('local', 'claude', { method: 'npm', realpath: '/opt/claude', version: '1.0.0' });
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({
      selections: { claude: { kind: 'path', path: '/opt/claude' } },
      customs: { 'local:claude': { kind: 'path', path: '/opt/claude' } },
      installRecords: { 'local:claude': { method: 'npm', realpath: '/opt/claude', version: '1.0.0' } },
    });
    expect(kvRow('host-dep:selections')).toBeUndefined();
  });

  it('a computer that kept them in the session database adopts them once and deletes them there', async () => {
    await open();
    fixture.sqlite.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)').run('host-dep:selections', JSON.stringify({ codex: { kind: 'cli', command: 'codex' } }), Date.now());
    fixture.sqlite.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)').run('host-dep:customs', JSON.stringify({ 'local:codex': { kind: 'cli', command: 'codex' } }), Date.now());
    expect(existsSync(file())).toBe(false);
    expect(await hostDependencyStore.getSelection('local', 'codex')).toEqual({ kind: 'cli', command: 'codex' });
    expect(await hostDependencyStore.getLastCustom('local', 'codex')).toEqual({ kind: 'cli', command: 'codex' });
    expect(kvRow('host-dep:selections')).toBeUndefined();
    expect(kvRow('host-dep:customs')).toBeUndefined();
    expect(JSON.parse(readFileSync(file(), 'utf8')).selections).toEqual({ codex: { kind: 'cli', command: 'codex' } });
  });

  // One build (#5730) opened a server's sessions at its userData root; adopting from there wrote an empty record.
  it('refuses to adopt from a session database outside an account\'s directory', async () => {
    await open();
    h.sessionDir = '/data';
    fixture.sqlite.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)').run('host-dep:selections', JSON.stringify({ claude: { kind: 'cli', command: 'reclaude' } }), Date.now());
    await expect(hostDependencyStore.getSelection('local', 'claude')).rejects.toThrow(/only from an account's session directory, not \/data$/);
    expect(existsSync(file())).toBe(false);
    expect(kvRow('host-dep:selections')).toBeDefined();
  });
});
