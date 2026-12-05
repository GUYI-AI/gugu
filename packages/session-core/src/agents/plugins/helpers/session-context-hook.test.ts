import { describe, expect, it } from 'vitest';
import { codexSessionContextHooks, codexSessionStartHookHash, sessionContextEnv, SESSION_CONTEXT_HOOK_COMMAND } from './session-context-hook';

describe('session context hook', () => {
  // Read from codex 0.174.0 itself: `codex app-server -c hooks.SessionStart=[{hooks=[{type="command",
  // command="echo session-context-probe",timeout=600}]}]`, then `hooks/list` → currentHash of that hook.
  it('hashes a session-flag SessionStart hook as Codex does', () => {
    expect(codexSessionStartHookHash('echo session-context-probe'))
      .toBe('sha256:8c011d25ae2798bdaa8f2db8996ba7f0985ba1edf4ff69cf69ca5c831914aab7');
  });

  it('trusts exactly the command it registers, under the session-flag layer key', () => {
    const hooks = codexSessionContextHooks('linux');
    expect(hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: SESSION_CONTEXT_HOOK_COMMAND, timeout: 600 }] }]);
    expect(hooks.state).toEqual({
      '/<session-flags>/config.toml:session_start:0:0': { trusted_hash: codexSessionStartHookHash(SESSION_CONTEXT_HOOK_COMMAND) },
    });
  });

  it('points the hook at the grant it rides on', () => {
    expect(sessionContextEnv('http://127.0.0.1:4100/mcp/abc/', 'Bearer cap')).toEqual({
      GUGU_SESSION_CONTEXT_URL: 'http://127.0.0.1:4100/mcp/abc/session-context',
      GUGU_SESSION_CONTEXT_AUTH: 'Bearer cap',
    });
    expect(sessionContextEnv('http://127.0.0.1:4100/mcp/abc', 'cap').GUGU_SESSION_CONTEXT_AUTH).toBe('Bearer cap');
  });
});
