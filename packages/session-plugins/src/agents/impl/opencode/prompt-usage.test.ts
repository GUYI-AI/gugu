import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { provider } from './index';
import { opencodePromptUsage } from './prompt-usage';

const usage = { inputTokens: 80, outputTokens: 11, thoughtTokens: 1, cachedReadTokens: 20, totalTokens: 112 };

it('counts independent input buckets and includes reasoning once', () => {
  expect(opencodePromptUsage(usage)).toEqual({ input: 80, output: 12, read: 20, write: 0 });
  expect(opencodePromptUsage({ ...usage, cachedWriteTokens: 3, totalTokens: 115 })?.write).toBe(3);
  for (const invalid of [null, { used: 1, size: 10 }, { ...usage, totalTokens: 92 },
    { ...usage, inputTokens: -1 }, { ...usage, thoughtTokens: null }, { ...usage, totalTokens: '112' }]) {
    expect(opencodePromptUsage(invalid)).toBeNull();
  }
});

it('accepts incurred usage on cancellation and ignores session/load or absent receipts', async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const observe = vi.fn();
  const idle = vi.fn();
  let stopReason = 'end_turn';
  let receipt: typeof usage | undefined = usage;
  stdin.on('data', (data) => {
    const { id } = JSON.parse(data.toString());
    stdout.write(JSON.stringify({ id, jsonrpc: '2.0', result: { stopReason, usage: receipt } }) + '\n');
  });
  try {
    const agent = provider.behavior.acp!.connect({ stdin, stdout }, () => ({
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      sessionEvent: ({ event }) => {
        if (event.kind === 'prompt_result' && event.usage) observe(event.usage);
        if (event.kind === 'agent_state' && event.state === 'idle') idle(event.stopReason);
      },
    }));
    await agent.loadSession!({ sessionId: 'local', cwd: '/mock', mcpServers: [] });
    expect(observe).not.toHaveBeenCalled();
    await agent.prompt({ sessionId: 'local', prompt: [{ type: 'text', text: 'not recorded' }] });
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith({ input: 80, output: 12, read: 20, write: 0 });
    stopReason = 'cancelled';
    await agent.prompt({ sessionId: 'local', prompt: [{ type: 'text', text: 'cancel' }] });
    expect(idle).toHaveBeenLastCalledWith('cancelled');
    expect(observe).toHaveBeenNthCalledWith(2, { input: 80, output: 12, read: 20, write: 0 });
    receipt = undefined;
    await agent.prompt({ sessionId: 'local', prompt: [] });
    await new Promise(resolve => setImmediate(resolve));
    expect(observe).toHaveBeenCalledTimes(2);
  } finally {
    stdout.end();
    stdin.end();
  }
});
