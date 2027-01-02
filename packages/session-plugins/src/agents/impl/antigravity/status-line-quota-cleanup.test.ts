import { mkdir, mkdtemp, readdir, readFile, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { PtySpawner } from '@gugu/session-core/pty';
import type { AgentAuthContext, AgentAuthStatus } from '@gugu/session-core/agents/plugins';
import { NodePtySpawner } from '@gugu/session-core/pty/node';
import { log } from '@gugu/session-shared/logger';
import { afterEach, expect, it, vi } from 'vitest';
import { REFUSED_QUOTA, VERIFY_LINK } from './refusal.fixture';
import { readAntigravityStatusLineQuota } from './status-line-quota';

// No shell or real sign-in. Exercise the public read on Windows too.
vi.mock('./acp-tier', () => ({ accountFingerprint: async () => null, createAgyProbeProfile: async () => ({}) }));
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, rm: vi.fn(fs.rm), rmdir: vi.fn(fs.rmdir) };
});
vi.mock('node:timers/promises', async original => ({
  ...await original<typeof import('node:timers/promises')>(), setTimeout: vi.fn(async () => {}),
}));

const ctx: AgentAuthContext = {
  cli: 'fixture', env: { GEMINI_HOME: 'fixture' }, exec: vi.fn(),
  fs: { read: vi.fn(), write: vi.fn(), delete: vi.fn(), exists: vi.fn(), list: vi.fn() },
};
const email = 'test@example.test';
const signedIn: AgentAuthStatus = { kind: 'authenticated', credentialKind: 'subscription', account: email };
const reading = { email, quota: { 'gemini-5h': { remaining_fraction: 0.75 } } };
let scratch: string | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(rmdir).mockReset();
  vi.mocked(rm).mockReset();
  vi.mocked(delay).mockClear();
  if (scratch) await rm(scratch, { recursive: true, force: true });
  scratch = undefined;
});

const locked = Object.assign(new Error('locked private path'), { code: 'EBUSY' });

function probe(payload: object, refusal = '', kill = () => {}) {
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
  const spawner: PtySpawner = NodePtySpawner.prototype;
  vi.spyOn(spawner, 'spawn').mockImplementation(async ({ cwd }) => {
    scratch = cwd;
    const profile = join(cwd, '.gemini', 'antigravity-cli');
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, 'fixture'), 'private profile');
    await writeFile(join(cwd, 'status.jsonl'), JSON.stringify(payload));
    if (refusal) await writeFile(join(cwd, 'agy.log'), refusal);
    return { onExit: report => report({ exitCode: 3 }), onData() {}, kill, resize() {}, write() {} };
  });
  // A locked cwd fails both recursive rm on the whole tree and direct rmdir on the empty shell.
  const remove = vi.mocked(rm).getMockImplementation()!;
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (path === scratch) throw locked;
    return remove(path, options);
  });
  vi.mocked(rmdir).mockRejectedValue(locked);
  return warn;
}

it('keeps a quota reading when the stopped probe still holds its directory and logs only the code', async () => {
  const warn = probe(reading);
  await expect(readAntigravityStatusLineQuota(ctx, signedIn)).resolves.toMatchObject({
    kind: 'windows', account: email, windows: [{ usedPercent: 25 }],
  });
  expect(await readdir(scratch!)).toEqual([]);
  expect(rmdir).toHaveBeenCalledTimes(5);
  expect(vi.mocked(delay).mock.calls.map(([ms]) => ms)).toEqual([200, 400, 600, 800]);
  expect(warn.mock.calls).toEqual([[expect.any(String), { code: 'EBUSY' }]]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('locked private path');
});

it('shares one retry budget across entries and removes the profile despite a locked log', async () => {
  const warn = probe(reading, 'fixture log');
  const remove = vi.mocked(rm).getMockImplementation()!;
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (path === join(scratch!, 'agy.log')) throw locked;
    return remove(path, options);
  });
  await expect(readAntigravityStatusLineQuota(ctx, signedIn)).resolves.toMatchObject({ kind: 'windows' });
  expect(await readdir(scratch!)).toEqual(['agy.log']);
  expect(vi.mocked(rm).mock.calls.every(([, options]) => !options?.maxRetries)).toBe(true);
  expect(vi.mocked(delay).mock.calls.map(([ms]) => ms)).toEqual([200, 400, 600, 800]);
  expect(warn).toHaveBeenCalledTimes(1);
});

it('removes a link without touching its target and retries a transient directory lock', async () => {
  const target = await mkdtemp(join(tmpdir(), 'agy-quota-target-'));
  try {
    await writeFile(join(target, 'fixture'), 'outside');
    const warn = probe(reading);
    vi.mocked(rmdir).mockReset().mockImplementationOnce(async () => {
      await symlink(target, join(scratch!, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
      throw locked;
    });
    await expect(readAntigravityStatusLineQuota(ctx, signedIn)).resolves.toMatchObject({ kind: 'windows' });
    await expect(readdir(scratch!)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(target, 'fixture'), 'utf8')).toBe('outside');
    expect(delay).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

it('still tries to remove the directory if stopping throws and suppresses unrecognized error details', async () => {
  const warn = probe(reading, '', () => { throw Object.assign(new Error(email), { code: email }); });
  await expect(readAntigravityStatusLineQuota(ctx, signedIn)).resolves.toMatchObject({ kind: 'windows', account: email });
  expect(warn.mock.calls.map(([, data]) => data)).toEqual([{ code: 'UNKNOWN' }, { code: 'EBUSY' }]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain(email);
});

it('shows no quota for a different account even if cleanup fails', async () => {
  probe({ ...reading, email: 'other@example.test' });
  await expect(readAntigravityStatusLineQuota(ctx, signedIn)).resolves.toMatchObject({
    kind: 'unavailable', reason: 'account-mismatch', replacesPrevious: true,
  });
});

it('keeps a refusal and its help link when cleanup also fails', async () => {
  probe({ email }, REFUSED_QUOTA);
  await expect(readAntigravityStatusLineQuota(ctx, signedIn)).resolves.toMatchObject({
    kind: 'unavailable', reason: 'error', message: 'Verify your account to continue.', helpLink: VERIFY_LINK,
  });
});

it('does not replace the original probe error with a cleanup error', async () => {
  probe({});
  await expect(readAntigravityStatusLineQuota(ctx, signedIn)).resolves.toMatchObject({
    kind: 'unavailable', reason: 'error', replacesPrevious: true, message: expect.stringContaining('agy 提前退出了'),
  });
});
