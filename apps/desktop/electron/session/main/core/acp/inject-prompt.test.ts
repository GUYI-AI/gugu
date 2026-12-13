import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeDeliveryEnvelopes, renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { AcpRuntime, createAcpProcedures } from '@gugu/session-runtime/acp-agents';
import { makeAcpHarness, makeStartInput } from '../../../../../../../packages/session-runtime/src/acp-agents/acp-test-support';
import { injectEmdashPromptDetached } from './inject-prompt';

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('./runtime-process/host', () => ({ getAcpRuntimeClient: async () => state.client }));
vi.mock('../sessions/session-deferred-messages', () => ({
  withDeferredMessagesBeforeAdmission: (_id: string, text: string, admit: (text: string) => unknown) => admit(text),
}));

const runtimes: AcpRuntime[] = [];
afterEach(async () => { for (const runtime of runtimes.splice(0)) await runtime.dispose(); });

async function busySession() {
  const harness = makeAcpHarness({ mergeEnvelopes: mergeDeliveryEnvelopes });
  const runtime = new AcpRuntime(harness.deps);
  runtimes.push(runtime);
  expect((await runtime.startSession(makeStartInput())).success).toBe(true);
  state.client = createAcpProcedures(runtime);
  let finish!: (result: { stopReason: 'end_turn' }) => void;
  harness.agent.prompt.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const first = runtime.sendPrompt('conv-1', { text: 'Run the long tool', origin: 'manual' });
  await harness.agent.called('prompt');
  return { harness, runtime, finish: async () => { finish({ stopReason: 'end_turn' }); await first; } };
}

describe('shared ACP prompt admission', () => {
  it('keeps client custody through the real runtime queue and its transcript', async () => {
    const { runtime, finish } = await busySession();
    const deliveries = [];
    for (const clientMessageId of ['client-single', 'client-triple']) {
      deliveries.push(await injectEmdashPromptDetached('conv-1', clientMessageId, { clientMessageId }));
    }
    expect(runtime.getSessionState('conv-1').queuedPrompts.map(prompt => prompt.clientMessageId))
      .toEqual(['client-single', 'client-triple']);
    await finish();
    await Promise.all(deliveries.map(delivery => delivery.completion));
    await vi.waitFor(() => {
      const history = runtime.getHistory('conv-1');
      if (!history.success) throw new Error('History unavailable');
      const clientIds = history.data.turns.flatMap(turn => turn.items.flatMap(item => item.kind === 'message' && item.role === 'user'
        && item._meta?.guguClientMessageId ? [item._meta.guguClientMessageId] : []));
      expect(clientIds).toEqual([expect.any(String), 'client-single', 'client-triple']);
      expect(new Set(clientIds).size).toBe(3);
    });
  });

  it.each(['promptRequired', 'injected', 'unknown'] as const)('settles the host admission of a stopped steer: %s', async outcome => {
    const { agent, deps } = makeAcpHarness({ providerId: 'codex', nativeState: true });
    agent.initialize.mockResolvedValue({ protocolVersion: 2, agentCapabilities: { loadSession: true }, _meta: { steering: { supported: true } } });
    const runtime = new AcpRuntime(deps);
    runtimes.push(runtime);
    expect((await runtime.startSession(makeStartInput({ providerId: 'codex' }))).success).toBe(true);
    state.client = createAcpProcedures(runtime);
    const ending = Promise.withResolvers<{ stopReason: 'cancelled' }>();
    const steer = Promise.withResolvers<{ outcome: 'promptRequired' | 'injected' }>();
    agent.prompt.mockReturnValueOnce(ending.promise);
    agent.extMethod.mockReturnValueOnce(steer.promise);
    const first = runtime.sendPrompt('conv-1', { text: 'first', origin: 'manual' });
    await agent.called('prompt');
    const admission = injectEmdashPromptDetached('conv-1', 'not received', {
      clientMessageId: 'held-message', origin: 'manual', steerIfBusy: true, noQueue: true,
    });
    void admission.catch(() => {});
    await agent.called('extMethod');
    await runtime.cancelTurn('conv-1', undefined, true);
    ending.resolve({ stopReason: 'cancelled' });
    await first;
    if (outcome === 'unknown') steer.reject(new Error('Lost native receipt'));
    else steer.resolve({ outcome });
    if (outcome === 'unknown') await expect(admission).rejects.toMatchObject({ code: 'CANCELLED' });
    else await expect(admission).resolves.toMatchObject({ outcome: outcome === 'promptRequired' ? 'busy' : 'started' });
    expect(agent.prompt).toHaveBeenCalledOnce();
    expect(runtime.getSessionState('conv-1').queuedPrompts).toEqual([]);
  });

  it('keeps image references on the same native prompt instead of making a second input', async () => {
    const promptDetached = vi.fn(async () => ({ requestId: 'native-1', queued: true }));
    state.client = { promptDetached, waitPromptDetached: async () => ({}) };
    const attachments = [{ type: 'attachment' as const, id: 'image-a', mimeType: 'image/png' as const }];
    const result = await injectEmdashPromptDetached('conv-1', 'caption', { origin: 'manual', attachments });
    await result.completion;
    expect(promptDetached).toHaveBeenCalledExactlyOnceWith({ sessionId: 'conv-1', prompt: { text: 'caption', origin: 'manual', attachments } });
  });
  it('forwards replaceable prompt options and retains a zero timestamp', async () => {
    const promptDetached = vi.fn(async () => ({ requestId: 'replacement', queued: false }));
    const waitPromptDetached = vi.fn(async () => ({}));
    state.client = { promptDetached, waitPromptDetached };
    const result = await injectEmdashPromptDetached('conv-1', 'new state', {
      clientMessageId: 'client-state', sentAt: 0, steerIfBusy: true, coalesceKey: 'state',
      origin: 'typed', hiddenContext: 'details', attachments: [], annotations: [],
    });
    expect(promptDetached).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'conv-1',
      prompt: { text: 'new state', clientMessageId: 'client-state', sentAt: 0, origin: 'typed', hiddenContext: 'details', coalesceKey: 'state' },
      steerIfBusy: true,
    });
    expect(waitPromptDetached).toHaveBeenCalledExactlyOnceWith({ requestId: 'replacement' });
    expect(result).toMatchObject({ outcome: 'started', turnId: 'replacement' });
    expect(await result.completion).toMatchObject({ success: true });
  });

  it.each([
    { missing: false, reason: 'queue closed', outcome: 'declined' },
    { missing: true, reason: '', outcome: 'missing' },
  ])('returns $outcome without waiting for completion', async ({ missing, reason, outcome }) => {
    const waitPromptDetached = vi.fn();
    state.client = { promptDetached: async () => ({ declined: true, missing, reason }), waitPromptDetached };
    const { completion, ...admission } = await injectEmdashPromptDetached('conv-1', 'message');
    expect(admission).toEqual(reason ? { outcome, reason } : { outcome });
    expect(await completion).toMatchObject({ success: true });
    expect(waitPromptDetached).not.toHaveBeenCalled();
  });

  it('returns the serialized provider error from detached completion', async () => {
    state.client = {
      promptDetached: async () => ({ requestId: 'provider-error', queued: true }),
      waitPromptDetached: async () => { throw new Error('provider stopped'); },
    };
    const result = await injectEmdashPromptDetached('conv-1', 'message');
    expect(result).toMatchObject({ outcome: 'queued', turnId: 'provider-error' });
    expect(await result.completion).toMatchObject({ success: false, error: { message: 'provider stopped' } });
  });

  it('keeps several idle-only replies as separate user messages with exact provider-visible text', async () => {
    const { harness, runtime, finish } = await busySession();
    const texts = ['Check the first result.\nKeep this line.', 'Check the second result.', 'Check the third result.'];
    const deliveries = [];
    for (const text of texts) deliveries.push(await injectEmdashPromptDetached('conv-1', text));
    expect(deliveries.map(delivery => delivery.outcome)).toEqual(['queued', 'queued', 'queued']);
    await finish();
    await Promise.all(deliveries.map(delivery => delivery.completion));
    await harness.agent.called('prompt', texts.length + 1);
    const sent = harness.agent.prompt.mock.calls.slice(1).map(([request]) => request.prompt);
    expect(sent).toEqual(texts.map(text => [{ type: 'text', text }]));
    const history = runtime.getHistory('conv-1');
    expect(history.success).toBe(true);
    if (!history.success) throw new Error('History unavailable');
    const userTexts = history.data.turns.flatMap(turn => turn.items.flatMap(item =>
      item.kind === 'message' && item.role === 'user' ? [item.text] : []));
    expect(userTexts).toEqual(['Run the long tool', ...texts]);
  });

  // Whose words a prompt is comes from its caller (the queued row's source), never from parsing the envelope.
  it('keeps the owner\'s private-chat messages in the same editable manual queue as project prompts', async () => {
    const { harness, runtime, finish } = await busySession();
    const envelopes = ['first request', 'second request'].map((content, index) => renderDeliveryEnvelope({
      route: 'chat', chat: 'dm-1', chatKind: 'dm', from: 'Owner', fromId: 'user:owner', fromType: 'human',
      messageId: `msg:human-${index}`, at: '2026-10-24 20:00 UTC', content,
    }));
    const deliveries = [];
    for (const text of envelopes) deliveries.push(await injectEmdashPromptDetached('conv-1', text, { origin: 'manual' }));
    const state = runtime.getSessionState('conv-1');
    expect(state.queuedPrompts.map(prompt => prompt.origin)).toEqual(['manual', 'manual']);
    await finish();
    await Promise.all(deliveries.map(delivery => delivery.completion));
    await harness.agent.called('prompt', envelopes.length + 1);
    expect(harness.agent.prompt.mock.calls.slice(1).map(([request]) => request.prompt))
      .toEqual(envelopes.map(text => [{ type: 'text', text }]));
  });

  it('retains delivery merging for real envelopes', async () => {
    const { harness, finish } = await busySession();
    const envelopes = ['first fact', 'second fact'].map((content, index) => renderDeliveryEnvelope({
      route: 'session-direct', from: 'Another task', fromId: 'session:other', messageId: `msg:${index}`,
      at: '2026-10-24 20:00 UTC', content,
    }));
    const deliveries = [];
    for (const text of envelopes) deliveries.push(await injectEmdashPromptDetached('conv-1', text));
    await finish();
    await Promise.all(deliveries.map(delivery => delivery.completion));
    await harness.agent.called('prompt', 2);
    expect(harness.agent.prompt.mock.calls.slice(1).map(([request]) => request.prompt)).toEqual([
      [{ type: 'text', text: mergeDeliveryEnvelopes(envelopes) }],
    ]);
  });
});
