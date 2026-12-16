import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createServerSessionBrowser } from './server-session-browser';
import { StandaloneBrowserPool } from './standalone-browser-pool';

const executable = process.env.GUGU_TEST_CHROMIUM;
it.skipIf(!executable)('keeps a local site preference through a second tab and a full Chrome restart', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gugu-profile-smoke-'));
  const server = createServer((req, res) => {
    if (req.url === '/choose') {
      res.writeHead(303, { 'Set-Cookie': 'theme=blue; Max-Age=3600; Path=/; HttpOnly', Location: '/' });
      res.end();
      return;
    }
    const choice = req.headers.cookie?.includes('theme=blue') ? 'blue' : 'default';
    res.end('<title>' + choice + '</title><form action="/choose" method="post"><button>Choose blue</button></form>');
  });
  const started = vi.fn();
  const pool = new StandaloneBrowserPool({
    profilesRoot: directory,
    installation: async () => ({ executable: executable!, version: execFileSync(executable!, ['--version'], { encoding: 'utf8' }).trim() }),
    create: ({ profile, version, executable }) => {
      started();
      return createServerSessionBrowser({
        binary: () => null, profile, log: { info: vi.fn(), warn: vi.fn() },
        standalone: { executable: { path: executable, version }, credentialStore: 'mock-keychain' },
      });
    },
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local test port');
    const url = 'http://127.0.0.1:' + address.port + '/';
    const open = (browserId: string) => pool.pageFor({
      browserId, partition: 'persist:gugu-browser-profile', url, signal: AbortSignal.timeout(10_000),
    });
    const first = await open('first');
    await vi.waitFor(() => expect(first.getTitle()).toBe('default'), { timeout: 5000 });
    await first.hostCommand!('Runtime.evaluate', { expression: 'document.querySelector("button").click()' });
    await vi.waitFor(() => expect(first.getTitle()).toBe('blue'), { timeout: 5000 });
    const second = await open('second');
    await vi.waitFor(() => expect(second.getTitle()).toBe('blue'), { timeout: 5000 });
    expect(started).toHaveBeenCalledOnce();
    await pool.closeTab('first');
    expect(pool.inUse).toBe(true);
    await pool.closeTab('second');
    expect(pool.inUse).toBe(false);
    const reopened = await open('reopened');
    await vi.waitFor(() => expect(reopened.getTitle()).toBe('blue'), { timeout: 5000 });
    expect(started).toHaveBeenCalledTimes(2);
  } finally {
    server.close();
    await pool.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 45_000);
