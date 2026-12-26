import { describe, expect, it } from 'vitest';
import { makeAcpHarness, makeStartInput } from '../acp-test-support';
import { AcpRuntime } from './runtime';

/**
 * How a provider's refusal at start reaches the caller (session-manager `toProviderSerializedError` /
 * `isAuthRequiredError`): the JSON-RPC code travels in front of the provider's own words, and a sign-in refusal is
 * recognised however deep the adapter wrapped it.
 */
describe('provider errors at session start', () => {
  const threadId = '019ff4fc-1e4b-7a20-a24a-353f95aa51b6';

  function forkingHarness() {
    const h = makeAcpHarness();
    h.agent.initialize.mockResolvedValueOnce({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } },
    });
    return h;
  }

  it('puts the JSON-RPC code in front of the message of a fork the provider has no session for', async () => {
    const h = forkingHarness();
    const rt = new AcpRuntime(h.deps);
    h.agent.unstable_forkSession.mockRejectedValueOnce({ code: -32600, message: `no rollout found for thread id ${threadId}` });

    const result = await rt.startSession(makeStartInput({ sessionId: 'side-chat:missing', forkFromProviderSessionId: 'source-session' }));

    expect(result).toMatchObject({
      success: false,
      error: { type: 'provider_session_missing', cause: { message: `-32600: no rollout found for thread id ${threadId}` } },
    });
    await rt.dispose();
  });

  it('puts the JSON-RPC code in front of the message of any other fork refusal', async () => {
    const h = forkingHarness();
    const rt = new AcpRuntime(h.deps);
    h.agent.unstable_forkSession.mockRejectedValueOnce({ code: -32603, message: 'fork exploded' });

    const result = await rt.startSession(makeStartInput({ sessionId: 'side-chat:refused', forkFromProviderSessionId: 'source-session' }));

    expect(result).toMatchObject({ success: false, error: { type: 'new_session_failed', cause: { message: '-32603: fork exploded' } } });
    await rt.dispose();
  });

  it('recognises a sign-in refusal the adapter wrapped in another error', async () => {
    const h = makeAcpHarness();
    const rt = new AcpRuntime(h.deps);
    h.agent.newSession.mockRejectedValueOnce({ message: 'wrapped', cause: { code: -32000, message: 'Authentication required' } });

    const result = await rt.startSession(makeStartInput({ sessionId: 'conv-wrapped-auth' }));

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.type).toBe('auth_required');
    await rt.dispose();
  });

  it('takes Codex\'s 401 on finding the account\'s workspace as a sign-in to renew, not as an engine that did not start', async () => {
    const h = makeAcpHarness();
    const rt = new AcpRuntime(h.deps);
    h.agent.newSession.mockRejectedValueOnce({ code: -32603, message: 'workspace routing discovery unauthorized (401)' });

    const result = await rt.startSession(makeStartInput({ sessionId: 'conv-refused-auth' }));

    expect(result).toMatchObject({ success: false, error: { type: 'auth_required' } });
    await rt.dispose();
  });
});
