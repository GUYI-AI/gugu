import { expect, it, vi } from 'vitest';
import { makeAcpHarness, makeStartInput } from '../acp-test-support';
import { AcpRuntime } from './runtime';

it('routes only successful live OpenCode counters under the owning Gugu session', async () => {
  const h = makeAcpHarness({ providerId: 'opencode' });
  const onPromptUsage = vi.fn();
  const rt = new AcpRuntime({ ...h.deps, onPromptUsage });
  const sessionId = 'gugu-session';
  try {
    await rt.resumeSession({ ...makeStartInput({ sessionId, providerId: 'opencode' }), providerSessionId: 'native' });
    const usage = { input: 10, output: 4, read: 2, write: 0 };
    h.client().sessionEvent({ sessionId: 'native', event: { kind: 'prompt_result', requestId: 'one' } });
    expect(onPromptUsage).not.toHaveBeenCalled();
    h.client().sessionEvent({ sessionId: 'native', event: { kind: 'prompt_result', requestId: 'two', usage } });
    expect(onPromptUsage).toHaveBeenCalledTimes(1);
    expect(onPromptUsage).toHaveBeenCalledWith({ sessionId, requestId: 'two', at: expect.any(Number), ...usage });
  } finally {
    await rt.dispose();
  }
});
