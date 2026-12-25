import { describe, expect, it } from 'vitest';
import { codexSessionContextHooks, codexSessionStartHookHash, sessionContextEnv, SESSION_CONTEXT_HOOK_COMMAND, withSessionContext } from './session-context-hook';
import type { SessionCapabilityBundle } from '../capabilities/session-bundle-materialization';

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

  const bundle: SessionCapabilityBundle = {
    mcpServers: [], env: {}, model: null, autonomy: null, packages: [],
    promptBlocks: { platform: '<platform/>', identity: '<agent_identity/>\n' },
  };
  const context = '<agent_profile/>\n<expert name="E">body</expert>';

  it('puts the session context after the identity block of a harness with neither hook nor system prompt', () => {
    const opened = withSessionContext('qwen', bundle, context);
    expect(opened.promptBlocks).toEqual({ platform: '<platform/>', identity: `<agent_identity/>\n${context}\n` });
    expect(opened.sessionContext).toBeUndefined();
  });

  it('hands Antigravity the session context for its system prompt, not its prompt blocks', () => {
    const opened = withSessionContext('antigravity', bundle, context);
    expect(opened.sessionContext).toBe(context);
    expect(opened.promptBlocks).toBe(bundle.promptBlocks);
  });

  it('refuses a harness whose SessionStart hook reads it', () => {
    expect(() => withSessionContext('claude', bundle, context)).toThrow(/SessionStart hook/);
  });

  it('leaves the bundle alone when there is no context, as for an agent that is not social', () => {
    expect(withSessionContext('opencode', bundle, '')).toBe(bundle);
  });
});
