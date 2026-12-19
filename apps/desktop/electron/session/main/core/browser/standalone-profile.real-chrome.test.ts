import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { createServerSessionBrowser } from './server-session-browser';
import { StandaloneBrowserPool } from './standalone-browser-pool';
import { COOKIE_KEY_DECISION_LIMIT_MS } from './standalone-cookie-key';
import { writeProfileCookies } from './standalone-cookie-write';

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
        standalone: { executable: { path: executable, version } },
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
    // A cold Chrome shows the first title within 340 ms on a heavily loaded Linux machine (100 runs); 5 s is the margin.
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

it.skipIf(!executable || process.platform === 'win32')('reports Chrome going away under an open tab, and the same tab opens again at its page', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gugu-crash-'));
  const server = createServer((_req, res) => { res.end('<title>here</title>'); });
  const crashed = vi.fn();
  const started = vi.fn();
  const pool = new StandaloneBrowserPool({
    profilesRoot: directory,
    installation: async () => ({ executable: executable!, version: execFileSync(executable!, ['--version'], { encoding: 'utf8' }).trim() }),
    create: ({ profile, version, executable }) => {
      started(profile);
      return createServerSessionBrowser({
        binary: () => null, profile, log: { info: vi.fn(), warn: vi.fn() },
        standalone: { executable: { path: executable, version }, onBrowserCrashed: crashed },
      });
    },
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local test port');
    const url = 'http://127.0.0.1:' + address.port + '/';
    const partition = 'persist:gugu-browser-profile';
    const open = () => pool.pageFor({ browserId: 'tab', partition, url, signal: AbortSignal.timeout(15_000) });
    const first = await open();
    await vi.waitFor(() => expect(first.getTitle()).toBe('here'), { timeout: 5000 });
    // This test's own Chrome: the oldest process started with its profile directory.
    const pid = Number(execFileSync('pgrep', ['-o', '-f', '--', `--user-data-dir=${pool.directoryFor(partition)}`], { encoding: 'utf8' }).trim());
    expect(pid).toBeGreaterThan(0);
    process.kill(pid, 'SIGKILL');
    await vi.waitFor(() => expect(crashed).toHaveBeenCalledWith(['tab']), { timeout: 10_000 });
    expect(first.isDestroyed()).toBe(true);

    // Reopening is the tab's ordinary open: a new Chrome for the same profile, the page at its address.
    const again = await vi.waitFor(() => open(), { timeout: 15_000 });
    await vi.waitFor(() => expect(again.getTitle()).toBe('here'), { timeout: 5000 });
    expect(started).toHaveBeenCalledOnce();
    await pool.closeTab('tab');
    expect(pool.livePartitions).toEqual([]);
    // A deliberate stop is no crash.
    expect(crashed).toHaveBeenCalledOnce();
  } finally {
    server.close();
    await pool.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

it.skipIf(!executable)('reports one tab whose page crashed while Chrome lives on, and the tab opens again at its page', async () => {
  // @@@crash-without-core - The page crashed here runs as root without a sandbox, so the kernel dumps its core. Where cores go
  // to systemd-coredump (GitHub's runners), dumping its ~1.4 TB of reserved address space kept the renderer in do_exit for
  // minutes, and Chrome reports a renderer only once it is gone. The Chrome started below inherits this filter: no memory dumped.
  if (process.platform === 'linux') await writeFile('/proc/self/coredump_filter', '0');
  const directory = await mkdtemp(path.join(tmpdir(), 'gugu-page-crash-'));
  const server = createServer((_req, res) => { res.end('<title>here</title>'); });
  const crashed = vi.fn();
  // What Chrome said about its targets, for a failure to show.
  const targetEvents: string[] = [];
  const onBrowserEvent = ({ method, params }: { method?: string; params?: Record<string, unknown> }) => {
    if (!method?.startsWith('Target.') || method === 'Target.targetInfoChanged' || method === 'Target.attachedToTarget') return;
    const info = params?.targetInfo as { targetId?: unknown } | undefined;
    targetEvents.push(`${method} ${String(params?.targetId ?? info?.targetId ?? params?.sessionId ?? '')}`);
  };
  const pool = new StandaloneBrowserPool({
    profilesRoot: directory,
    installation: async () => ({ executable: executable!, version: execFileSync(executable!, ['--version'], { encoding: 'utf8' }).trim() }),
    create: ({ profile, version, executable }) => createServerSessionBrowser({
      binary: () => null, profile, log: { info: vi.fn(), warn: vi.fn() },
      standalone: { executable: { path: executable, version }, onBrowserCrashed: crashed, onBrowserEvent },
    }),
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local test port');
    const url = 'http://127.0.0.1:' + address.port + '/';
    const partition = 'persist:gugu-browser-profile';
    const open = (browserId: string) => pool.pageFor({ browserId, partition, url, signal: AbortSignal.timeout(15_000) });
    const first = await open('tab');
    const other = await open('other');
    await vi.waitFor(() => expect(first.getTitle()).toBe('here'), { timeout: 5000 });
    // Only this tab's renderer dies.
    // It answers with an error once the renderer is gone; kept for a failure to show.
    let crashReply = 'no answer';
    void first.hostCommand!('Page.crash', {}).then(value => { crashReply = `answered ${JSON.stringify(value)}`; }, error => { crashReply = String(error); });
    await vi.waitFor(() => expect(crashed, `Page.crash: ${crashReply}; target events: ${targetEvents.join(', ')}`)
      .toHaveBeenCalledWith(['tab']), { timeout: 10_000 });
    expect(crashed).toHaveBeenCalledOnce();
    expect(other.isDestroyed()).toBe(false);

    const again = await open('tab');
    expect(again).not.toBe(first);
    await vi.waitFor(() => expect(again.getTitle()).toBe('here'), { timeout: 5000 });
    await pool.closeTab('tab');
    await pool.closeTab('other');
    expect(pool.livePartitions).toEqual([]);
  } finally {
    server.close();
    await pool.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

// Pins standalone-cookie-key.ts to the Chrome we ship: the histogram it reads exists in this Chrome, says it holds its key,
// and a cookie written after that check is on disk once Chrome has closed. A Chrome upgrade that renames the histogram turns
// this red (the check would answer "cannot tell" for every import). It lives in this file so that it runs after the
// other real-Chrome tests here, not beside them (with one more Chrome running at once, the restart test above failed now
// and then).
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
