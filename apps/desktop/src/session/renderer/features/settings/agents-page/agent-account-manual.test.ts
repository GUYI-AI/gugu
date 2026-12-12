import { describe, expect, it } from 'vitest';
import { signInManualCommand } from './agent-account';

// OpenCode 2.x has no `auth login -p` and its `auth login` waits on an arrow-key menu (2.4.3, gpu2 2026-12-01):
// the sign-in window says so and gives the command to run in a terminal instead of starting one that fails.
describe('sign-in that only works from a terminal', () => {
  // As OpenCode's plugin declares it (`impl/opencode/index.ts`; the declaration is pinned in its version-line test).
  const method = {
    kind: 'cli-login' as const, id: 'opencode-login', name: 'Sign in with OpenCode',
    args: ['auth', 'login', '-p', 'opencode'], unsupportedFrom: '2.0.0', manualArgs: ['auth', 'login'],
  };
  const agent = (version: string | null) => ({ id: 'opencode', version, command: '/home/u/.local/bin/opencode' });

  it('OpenCode 2.x: run `opencode auth login` in a terminal', () => {
    expect(signInManualCommand(method, agent('2.4.3'))).toEqual({ command: 'opencode auth login', version: '2.4.3' });
    expect(signInManualCommand(method, agent('2.0.0'))?.command).toBe('opencode auth login');
  });

  it('OpenCode 1.x, or a version that cannot be read: the sign-in window runs as before', () => {
    expect(signInManualCommand(method, agent('1.19.6'))).toBeNull();
    expect(signInManualCommand(method, agent(null))).toBeNull();
  });
});
