import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { createServerSessionBrowser } from './server-session-browser';
import { StandaloneBrowserPool } from './standalone-browser-pool';
import { COOKIE_KEY_DECISION_LIMIT_MS } from './standalone-cookie-key';
import { writeProfileCookies } from './standalone-cookie-write';

// Pins standalone-cookie-key.ts to the Chrome we ship: the histogram it reads exists in this Chrome, says it holds its key,
// and a cookie written after that check is on disk once Chrome has closed. A Chrome upgrade that renames the histogram turns
// this red (the check would answer "cannot tell" for every import).
const executable = process.env.GUGU_TEST_CHROMIUM;
it.skipIf(!executable)('the cookie key check passes on the shipped Chrome, and what is written then reaches disk', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gugu-cookie-key-'));
  const pool = new StandaloneBrowserPool({
    profilesRoot: directory,
    installation: async () => ({ executable: executable!, version: execFileSync(executable!, ['--version'], { encoding: 'utf8' }).trim() }),
    create: ({ profile, version, executable }) => createServerSessionBrowser({
      binary: () => null, profile, log: { info: vi.fn(), warn: vi.fn() },
      standalone: { executable: { path: executable, version }, automationControlled: false },
    }),
  });
  try {
    const partition = 'persist:gugu-browser-profile-keycheck';
    const result = await writeProfileCookies(operation => pool.holdProfileHost(partition, operation), [{
      url: 'https://keycheck.test/', name: 'probe', value: 'p1', path: '/', secure: false, httpOnly: false, expires: Math.floor(Date.now() / 1000) + 86_400,
    }], { keepExisting: false, keyLimitMs: COOKIE_KEY_DECISION_LIMIT_MS });
    expect(result.written).toBe(1);
    expect(pool.inUse).toBe(false);
    const db = new DatabaseSync(path.join(pool.directoryFor(partition), 'Default', 'Cookies'), { readOnly: true });
    try {
      expect(db.prepare("SELECT name FROM cookies WHERE host_key = 'keycheck.test'").all()).toEqual([{ name: 'probe' }]);
    } finally { db.close(); }
  } finally {
    await pool.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
