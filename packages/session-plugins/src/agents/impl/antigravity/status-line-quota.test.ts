import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAuthContext, AgentAuthStatus } from '@gugu/session-core/agents/plugins';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureExecutable } from '../../../../../../tests/support/fixtureExecutable';
import { quotaFromStatusLine, readAntigravityStatusLineQuota } from './status-line-quota';
import { readAntigravityUsage } from './subscription';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const ROW = 'row-account@example.test';
const signedIn = (account?: string): AgentAuthStatus => ({ kind: 'authenticated', credentialKind: 'subscription', ...(account ? { account } : {}) });
const QUOTA = {
  'gemini-5h': { remaining_fraction: 0.75, reset_time: '2026-12-09T18:00:00Z', reset_in_seconds: 3600 },
  'gemini-weekly': { remaining_fraction: 0.5, reset_time: '2026-12-14T00:00:00Z', reset_in_seconds: 400_000 },
  '3p-5h': { remaining_fraction: 1, reset_time: '2026-12-09T19:00:00Z' },
  '3p-weekly': { remaining_fraction: 0.2, reset_time: '2026-12-15T00:00:00Z' },
};
/** The quota of a real agy 1.5.27 status line (a Pro account at its Gemini weekly limit). */
const MEASURED = {
  '3p-5h': { remaining_fraction: 1 },
  '3p-weekly': { remaining_fraction: 0.5, reset_time: '2026-12-15T13:38:36Z', reset_in_seconds: 531_960 },
  'gemini-5h': { remaining_fraction: 1, reset_time: '2026-12-09T13:22:45Z', reset_in_seconds: 12_609, disabled: true },
  'gemini-weekly': { remaining_fraction: 0, reset_time: '2026-12-13T14:09:15Z', reset_in_seconds: 360_999 },
};

/**
 * A fake interactive agy: it runs the status-line command from `--settings` with its state on stdin, in the order a real
 * one does (authenticating, then the account, then quota). The account it reports is its own (FAKE_AGY_EMAIL), whatever
 * token files the root holds. Anything typed on its terminal is recorded.
 */
const FAKE_AGY = `#!/usr/bin/env node
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const env = process.env;
fs.writeFileSync(env.FAKE_AGY_LOG, JSON.stringify({ argv: process.argv.slice(2), geminiHome: env.GEMINI_HOME, tty: process.stdin.isTTY === true,
  mcp: fs.readFileSync(env.GEMINI_HOME + '/config/mcp_config.json', 'utf8') }));
const command = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--settings') + 1], 'utf8')).statusLine.command;
const report = state => execFileSync('/bin/sh', ['-c', command], { input: JSON.stringify({ version: '1.5.27', product: 'antigravity', ...state }) });
process.stdin.on('data', data => fs.appendFileSync(env.FAKE_AGY_TYPED, String(data)));
if (env.FAKE_AGY_MODE === 'exit') { process.stderr.write('boom'); process.exit(3); }
report({ agent_state: 'authenticating' });
report({ agent_state: 'authenticating' });
if (env.FAKE_AGY_MODE === 'ok') {
  report({ agent_state: 'initializing', email: env.FAKE_AGY_EMAIL });
  report({ agent_state: 'initializing', email: env.FAKE_AGY_EMAIL, quota: JSON.parse(env.FAKE_AGY_QUOTA) });
}
setInterval(() => {}, 1000);
`;

async function fixture(options: { email?: string; mode?: string; quota?: unknown } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'agy-quota-test-'));
  roots.push(root);
  const home = join(root, '.gemini');
  await mkdir(join(home, 'antigravity-cli'), { recursive: true });
  // Two file sign-ins of other accounts beside the one agy uses: Gugu must not choose between them.
  await writeFile(join(home, 'jetski-standalone-oauth-token'), JSON.stringify({ token: { refresh_token: 'old-a' }, id_token_email: 'old-a@example.test' }));
  await writeFile(join(home, 'antigravity-cli', 'antigravity-oauth-token'), JSON.stringify({ token: { refresh_token: 'old-b' }, id_token_email: 'old-b@example.test' }));
  const cli = join(root, 'agy');
  fixtureExecutable(cli, FAKE_AGY);
  const log = join(root, 'agy-log.json');
  const typed = join(root, 'typed.txt');
  const ctx = {
    cli,
    env: {
      ...process.env, HOME: root, GEMINI_HOME: home, FAKE_AGY_LOG: log, FAKE_AGY_TYPED: typed,
      FAKE_AGY_EMAIL: options.email ?? ROW, FAKE_AGY_MODE: options.mode ?? 'ok', FAKE_AGY_QUOTA: JSON.stringify(options.quota ?? QUOTA),
    },
    fsFollowsConfigRoot: true,
    fs: { read: vi.fn().mockRejectedValue(new Error('credentials are agy’s to read')) },
    exec: vi.fn().mockRejectedValue(new Error('no one-shot agy run')),
  } as unknown as AgentAuthContext;
  return { ctx, root, home, log, typed };
}

const plan = { payer: 'subscription' as const, plan: 'Google AI Pro' };

describe.skipIf(process.platform === 'win32')('Antigravity quota comes from agy’s own status line', () => {
  it('reads the account agy itself signed in to, with no credential read by Gugu, and every group', async () => {
    // agy's choice (keychain here) is neither of the two file sign-ins in the root.
    const { ctx, home, log, typed } = await fixture({ email: 'Keychain-Account@example.test' });
    await expect(readAntigravityUsage(ctx, plan, signedIn('keychain-account@example.test'))).resolves.toEqual({
      kind: 'windows', account: 'Keychain-Account@example.test', readAt: expect.any(Number), windows: [
        { group: 'Gemini models', windowMinutes: 300, usedPercent: 25, resetsAt: Date.parse('2026-12-09T18:00:00Z') },
        { group: 'Gemini models', windowMinutes: 10_080, usedPercent: 50, resetsAt: Date.parse('2026-12-14T00:00:00Z') },
        { group: 'Claude and GPT models', windowMinutes: 300, usedPercent: 0, resetsAt: Date.parse('2026-12-09T19:00:00Z') },
        { group: 'Claude and GPT models', windowMinutes: 10_080, usedPercent: 80, resetsAt: Date.parse('2026-12-15T00:00:00Z') },
      ],
    });
    // A keystroke would answer agy's trust question or sign-in menu.
    expect(ctx.fs.read).not.toHaveBeenCalled();
    expect(ctx.exec).not.toHaveBeenCalled();
    const run = JSON.parse(await readFile(log, 'utf8'));
    // Interactive, on a probe copy of the account root with no MCP servers; the settings are for that run only.
    expect(run).toMatchObject({ tty: true, mcp: '{"mcpServers":{}}\n' });
    expect(run.geminiHome).not.toBe(home);
    expect(run.argv[0]).toBe('--settings');
    await expect(readFile(typed, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('shows no figure when agy is signed in to another account than the row', async () => {
    const { ctx } = await fixture({ email: 'other@example.test' });
    const reading = await readAntigravityUsage(ctx, plan, signedIn(ROW));
    expect(reading).toMatchObject({ kind: 'unavailable', reason: 'account-mismatch', replacesPrevious: true });
    expect(reading).not.toHaveProperty('windows');
    expect(JSON.stringify(reading)).not.toContain('@');
  });

  it('says not signed in when agy never gets past signing in, and types nothing that could start a sign-in', async () => {
    const { ctx, typed } = await fixture({ mode: 'signed-out' });
    await expect(readAntigravityStatusLineQuota(ctx, signedIn(), 2_000)).resolves.toMatchObject({ kind: 'unavailable', reason: 'not-signed-in' });
    await expect(readFile(typed, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('gives the reason and no stale figure when agy fails', async () => {
    const { ctx } = await fixture({ mode: 'exit' });
    await expect(readAntigravityUsage(ctx, plan, signedIn(ROW))).resolves.toMatchObject({
      kind: 'unavailable', reason: 'error', replacesPrevious: true, message: expect.stringContaining('agy 提前退出了'),
    });
  });
});

describe('Antigravity status-line payload', () => {
  it('reads a real agy status line, its disabled window shown as disabled, not as quota left', () => {
    expect(quotaFromStatusLine({ agent_state: 'initializing', email: 'user@example.com', quota: MEASURED }, 'user@example.com')).toEqual({
      kind: 'windows', account: 'user@example.com', readAt: expect.any(Number),
      windows: [
        { group: 'Gemini models', windowMinutes: 10_080, usedPercent: 100, resetsAt: Date.parse('2026-12-13T14:09:15Z') },
        { group: 'Claude and GPT models', windowMinutes: 300, usedPercent: 0 },
        { group: 'Claude and GPT models', windowMinutes: 10_080, usedPercent: 50, resetsAt: Date.parse('2026-12-15T13:38:36Z') },
      ],
      notReported: [{ group: 'Gemini models', windowMinutes: 300, disabled: true }],
    });
  });


  it('lists a group agy leaves out as not reported, never filled from another group', () => {
    const quota = { 'gemini-5h': QUOTA['gemini-5h'], 'gemini-weekly': QUOTA['gemini-weekly'], '3p-weekly': { disabled: true } };
    const reading = quotaFromStatusLine({ email: ROW, quota }, ROW);
    expect(reading).toMatchObject({
      kind: 'windows',
      windows: [{ group: 'Gemini models', windowMinutes: 300 }, { group: 'Gemini models', windowMinutes: 10_080 }],
      notReported: [{ group: 'Claude and GPT models', windowMinutes: 300 }, { group: 'Claude and GPT models', windowMinutes: 10_080, disabled: true }],
    });
    expect(reading.kind === 'windows' && reading.windows).toHaveLength(2);
  });

  it('shows no figure when the payload does not say whose quota it is', () => {
    expect(quotaFromStatusLine({ quota: QUOTA }, ROW)).toMatchObject({ kind: 'unavailable', reason: 'error', replacesPrevious: true });
  });

  it('compares accounts without regard to case, and accepts a row that names none', () => {
    expect(quotaFromStatusLine({ email: 'Row-Account@Example.test', quota: QUOTA }, ROW)).toMatchObject({ kind: 'windows' });
    expect(quotaFromStatusLine({ email: ROW, quota: QUOTA }, undefined)).toMatchObject({ kind: 'windows', account: ROW });
  });
});
