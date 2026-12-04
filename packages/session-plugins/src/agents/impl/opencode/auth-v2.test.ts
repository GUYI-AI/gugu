import { describe, expect, it, vi } from 'vitest';
import type { AgentAuthContext } from '@gugu/session-core/agents/plugins';
import { opencodeAuthStatus, statusFromV2AuthList } from './auth';

// Real `auth list` outputs of OpenCode 2.4.3 (gpu2 2026-12-02): after storing a key, and on a fresh home.
describe('OpenCode 2.x sign-in reading', () => {
  it('reads the 2.x list: a row means signed in, the empty message means not', () => {
    expect(statusFromV2AuthList('OpenCode  OpenCode                    stored\n')).toEqual({ kind: 'authenticated' });
    expect(statusFromV2AuthList('No authenticated integrations\n')).toEqual({ kind: 'unauthenticated' });
    expect(statusFromV2AuthList('')).toEqual({ kind: 'unknown' });
  });

  const ctx = (cliVersion: string | null, stdout: string) => {
    const exec = vi.fn(async () => ({ stdout, stderr: '' }));
    return { exec, ctx: { cli: '/bin/opencode', cliVersion, exec, env: {}, fs: {} as never, fsFollowsConfigRoot: true } as AgentAuthContext };
  };

  it('asks 2.x with --standalone, so no background service is left running', async () => {
    const { exec, ctx: c } = ctx('2.4.3', 'OpenCode  OpenCode   stored\n');
    expect(await opencodeAuthStatus(c)).toEqual({ kind: 'authenticated' });
    expect(exec).toHaveBeenCalledWith('/bin/opencode', ['auth', 'list', '--standalone'], expect.anything());
  });

  it('asks 1.x as before (it rejects --standalone)', async () => {
    const { exec, ctx: c } = ctx('1.19.6', '┌  Credentials ~/.local/share/opencode/auth.json\n│\n└  0 credentials\n');
    expect(await opencodeAuthStatus(c)).toEqual({ kind: 'unauthenticated' });
    expect(exec).toHaveBeenCalledWith('/bin/opencode', ['auth', 'list'], expect.anything());
  });
});
