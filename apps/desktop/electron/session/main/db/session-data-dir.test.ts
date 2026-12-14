import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ userData: '', owner: null as string | null }));
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }));
vi.mock('@gugu/core', () => ({ readDeviceRuntimeOwner: () => mocks.owner }));

async function fresh() {
  vi.resetModules();
  return import('./session-data-dir');
}

beforeEach(async () => { mocks.userData = await mkdtemp(join(tmpdir(), 'session-data-')); mocks.owner = null; });
afterEach(async () => { await rm(mocks.userData, { recursive: true, force: true }); });

it('moves the shared session data into the account that signed in last, once', async () => {
  for (const name of ['gugu4.db', 'gugu4.db-wal', 'gugu4.db.session-search.sqlite']) await writeFile(join(mocks.userData, name), name);
  await mkdir(join(mocks.userData, 'session-journal'));
  await writeFile(join(mocks.userData, 'session-journal', 'S.jsonl'), '{}');
  await writeFile(join(mocks.userData, 'settings.json'), '{}');
  mocks.owner = 'account-a';
  const { sessionDataDir, sessionDataAccountId } = await fresh();
  const dir = join(mocks.userData, 'accounts', 'account-a');
  expect(sessionDataDir()).toBe(dir);
  expect(sessionDataAccountId()).toBe('account-a');
  expect((await readdir(dir)).sort()).toEqual(['gugu4.db', 'gugu4.db-wal', 'gugu4.db.session-search.sqlite', 'session-journal']);
  expect(existsSync(join(dir, 'session-journal', 'S.jsonl'))).toBe(true);
  // Machine-level data stays where it is.
  expect((await readdir(mocks.userData)).sort()).toEqual(['accounts', 'settings.json']);

  // Another account starts empty; the first keeps its data.
  mocks.owner = 'account-b';
  expect((await fresh()).sessionDataDir()).toBe(join(mocks.userData, 'accounts', 'account-b'));
  expect(await readdir(join(mocks.userData, 'accounts', 'account-b'))).toEqual([]);
  expect(existsSync(join(dir, 'gugu4.db'))).toBe(true);
});

it('stops the start rather than split the data between two places', async () => {
  await writeFile(join(mocks.userData, 'gugu4.db'), 'shared');
  await mkdir(join(mocks.userData, 'accounts', 'account-a'), { recursive: true });
  await writeFile(join(mocks.userData, 'accounts', 'account-a', 'gugu4.db'), 'own');
  mocks.owner = 'account-a';
  await expect(fresh().then((m) => m.sessionDataDir())).rejects.toThrow(/already has gugu4.db/);
});

it('leaves the shared data alone before any account has signed in', async () => {
  await writeFile(join(mocks.userData, 'gugu4.db'), 'shared');
  const { sessionDataDir, sessionDataAccountId } = await fresh();
  expect(sessionDataDir()).toBe(join(mocks.userData, 'accounts', 'signed-out'));
  expect(sessionDataAccountId()).toBeNull();
  expect(existsSync(join(mocks.userData, 'gugu4.db'))).toBe(true);
});
