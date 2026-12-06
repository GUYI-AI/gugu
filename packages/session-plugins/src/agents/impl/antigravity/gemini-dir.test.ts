import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pluginRegistry } from '../../registry';
import { buildAntigravityAcpSpawn } from './acp-routing';
import { ANTIGRAVITY_CLI_PROGRAM } from './auth';

/**
 * agy keeps a saved account's sign-in (the token file and `cache/acp-auth-state.json`) under the directory given by
 * `--gemini-dir`, not under HOME (traced on agy 1.5.24, Linux; Windows logs the same file storage). So the sign-in and
 * every later reader of it must name the same directory: the account's `GEMINI_HOME`, directly or through a view of it
 * (./mcp-state-view.ts). Sign-in is checked here on every platform, and a session's view on this one; the account's environment (with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`) is the one the host hands each of them.
 */
const agy = () => pluginRegistry.get('antigravity')!;
const geminiDir = (args: readonly string[]) => args[args.indexOf('--gemini-dir') + 1];

afterEach(() => { vi.unstubAllGlobals(); });

describe('Antigravity sign-in and its readers name one --gemini-dir', () => {
  it.each(['darwin', 'linux', 'win32'] as const)('on %s', (platform) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
    const root = platform === 'win32' ? 'C:\\Users\\a\\AppData\\Roaming\\Gugu\\harness-connections\\antigravity\\acct\\.gemini' : '/data/harness-connections/antigravity/acct/.gemini';
    const env = { GEMINI_HOME: root, SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 2', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' };
    const cli = platform === 'win32' ? 'C:\\gugu\\agents\\mise-bin\\agy.exe' : '/gugu/agents/mise-bin/agy';

    const login = agy().behavior.auth?.programs?.[ANTIGRAVITY_CLI_PROGRAM]?.buildLoginCommand?.({ cli, env }, 'google');
    expect(login).toBeTruthy();
    expect(login!.args.slice(-4)).toEqual(['acp', '--login', '--gemini-dir', root]);
    // POSIX runs agy through the launcher (HOME is the vault's parent, so HOME-relative files land beside it); Windows runs it as is.
    expect(login!.command).toBe(platform === 'win32' ? cli : '/bin/sh');

    // A sign-in through ACP (`authProgram` is set only there) writes the account's own dir.
    const signIn = buildAntigravityAcpSpawn({ cwd: '/work/project', cli, env, authProgram: ANTIGRAVITY_CLI_PROGRAM });
    expect(signIn).toEqual({ command: cli, args: ['acp', '--stdio', '--gemini-dir', root], env });
    expect(geminiDir(signIn.args)).toBe(geminiDir(login!.args));
  });
});

describe('a chat session or catalog probe reads the same dir through a view of its own', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'agy-gemini-dir-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('links the sign-in back to the account dir', () => {
    const root = join(home, '.gemini');
    mkdirSync(join(root, 'antigravity-cli'), { recursive: true });
    writeFileSync(join(root, 'antigravity-cli', 'antigravity-oauth-token'), '{}');
    const env = { GEMINI_HOME: root };
    // Through the registered behavior, as the session and the catalog probe call it: `release` must survive the wrapper.
    const spawn = agy().behavior.acp!.buildSpawn({ cwd: '/work/project', cli: '/gugu/agy', env });
    const view = geminiDir(spawn.args)!;
    expect(view.startsWith(join(home, '.gemini-views') + sep)).toBe(true);
    expect(spawn.env).toBe(env);
    expect(realpathSync(join(view, 'antigravity-cli', 'antigravity-oauth-token'))).toBe(realpathSync(join(root, 'antigravity-cli', 'antigravity-oauth-token')));
    spawn.release!();
    expect(existsSync(view)).toBe(false);
  });
});
