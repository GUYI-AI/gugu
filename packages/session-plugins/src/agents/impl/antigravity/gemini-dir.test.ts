import { afterEach, describe, expect, it, vi } from 'vitest';
import { pluginRegistry } from '../../registry';
import { buildAntigravityAcpSpawn } from './acp-routing';
import { ANTIGRAVITY_CLI_PROGRAM } from './auth';

/**
 * agy keeps a saved account's sign-in (the token file and `cache/acp-auth-state.json`) under the directory given by
 * `--gemini-dir`, not under HOME (traced on agy 1.5.24, Linux; Windows logs the same file storage). So the sign-in and
 * every later reader of it must name the same directory: the account's `GEMINI_HOME`. Sign-in, the chat sessions and the model catalog are checked here, on every
 * platform; the account's environment (with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`) is the one the host hands each of them.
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

    // A chat session (a companion program is selected) and the model catalog probe (no program named) start the same way.
    for (const authProgram of [ANTIGRAVITY_CLI_PROGRAM, undefined]) {
      const spawn = buildAntigravityAcpSpawn({ cwd: '/work/project', cli, env, ...(authProgram ? { authProgram } : {}) });
      expect(spawn).toEqual({ command: cli, args: ['acp', '--stdio', '--gemini-dir', root], env });
      expect(geminiDir(spawn.args)).toBe(geminiDir(login!.args));
    }
  });
});
