import type { PromptResponse } from '@agentclientprotocol/sdk';
import { describe, expect, it, vi } from 'vitest';
import { FakeAcpAgent, FakeAcpProcessHost } from './acp-test-support';
import { runAcpTextPrompt } from './text-run';

function setup(answer: (agent: FakeAcpAgent) => Promise<PromptResponse> | PromptResponse) {
  const agent = new FakeAcpAgent();
  const host = new FakeAcpProcessHost();
  const handles: Array<{ stop: { mock: { calls: unknown[] } } }> = [];
  const spawn = host.spawn.bind(host);
  vi.spyOn(host, 'spawn').mockImplementation(async (spec) => {
    const handle = await spawn(spec);
    handles.push(handle as never);
    return handle;
  });
  agent.prompt.mockImplementation(async () => answer(agent));
  const run = (textOnly: Parameters<typeof runAcpTextPrompt>[1]['textOnly'] = {}, signal = new AbortController().signal, model?: string) =>
    runAcpTextPrompt(
      { host, behavior: { ...agent.behavior, buildSpawn: vi.fn() } },
      {
        providerId: 'claude',
        spawn: { command: 'fake', args: [], env: {}, cwd: '/scratch' },
        textOnly,
        prompt: 'describe the change',
        signal,
        model,
      },
    );
  return { agent, handles, run };
}

const say = (agent: FakeAcpAgent, text: string) => agent.capturedClient!.sessionEvent({
  sessionId: 'session-1',
  event: { kind: 'message', role: 'assistant', messageId: 'm1', text, contentMode: 'append' },
});

describe('runAcpTextPrompt', () => {
  it('returns the answer, gives no MCP server, refuses permission and stops the process', async () => {
    const { agent, handles, run } = setup(async (self) => {
      say(self, 'hello ');
      say(self, 'there');
      const decision = await self.capturedClient!.requestPermission({ sessionId: 'session-1', options: [] });
      expect(decision).toEqual({ outcome: { outcome: 'cancelled' } });
      return { stopReason: 'end_turn' };
    });
    await expect(run({ sessionMeta: { only: 'text' } })).resolves.toEqual({ text: 'hello there' });
    expect(agent.newSession).toHaveBeenCalledWith({ cwd: '/scratch', mcpServers: [], _meta: { only: 'text' } });
    expect(handles[0]!.stop.mock.calls).toHaveLength(1);
  });

  it('throws the answer away when the agent calls a tool', async () => {
    const { handles, run } = setup((self) => {
      say(self, 'let me look');
      self.capturedClient!.sessionEvent({
        sessionId: 'session-1',
        event: { kind: 'tool_call', toolCallId: 't1', title: 'ls', toolKind: 'execute', status: 'pending', parentToolCallId: null, locations: [] },
      });
      return new Promise<PromptResponse>(() => {});
    });
    await expect(run()).rejects.toMatchObject({ reason: 'tool' });
    expect(handles[0]!.stop.mock.calls).toHaveLength(1);
  });

  it('does not prompt an agent that cannot be put in the mode that asks first', async () => {
    const { agent, run } = setup(() => ({ stopReason: 'end_turn' }));
    await expect(run({ modeId: 'ask' })).rejects.toMatchObject({ reason: 'mode' });
    expect(agent.prompt).not.toHaveBeenCalled();
  });

  it('switches to the asking mode before the prompt', async () => {
    const { agent, run } = setup((self) => {
      say(self, 'ok');
      return { stopReason: 'end_turn' };
    });
    agent.newSession.mockResolvedValue({
      sessionId: 'session-1',
      modes: { currentModeId: 'yolo', availableModes: [{ id: 'yolo', name: 'Yolo' }, { id: 'ask', name: 'Ask' }] },
    });
    await run({ modeId: 'ask' });
    expect(agent.setSessionMode).toHaveBeenCalledWith({ sessionId: 'session-1', modeId: 'ask' });
  });

  it('ends on the caller abort with its reason and stops the process', async () => {
    const controller = new AbortController();
    const { handles, run } = setup(() => {
      controller.abort(new Error('stopped by the person'));
      return new Promise<PromptResponse>(() => {});
    });
    await expect(run({}, controller.signal)).rejects.toThrow('stopped by the person');
    expect(handles[0]!.stop.mock.calls).toHaveLength(1);
  });

  const offering = (agent: FakeAcpAgent) => agent.newSession.mockResolvedValue({
    sessionId: 'session-1',
    configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'house',
      options: [{ value: 'house', name: 'House' }, { value: 'mine', name: 'Mine' }] }],
  });

  it('puts the run on the model asked for before the prompt', async () => {
    const { agent, run } = setup((self) => {
      say(self, 'ok');
      return { stopReason: 'end_turn' };
    });
    offering(agent);
    await expect(run({}, undefined, 'mine')).resolves.toEqual({ text: 'ok', model: 'Mine' });
    expect(agent.setSessionConfigOption).toHaveBeenCalledWith({ sessionId: 'session-1', configId: 'model', value: 'mine' });
  });

  it('sends nothing when the agent does not offer the model asked for', async () => {
    const { agent, handles, run } = setup(() => ({ stopReason: 'end_turn' }));
    offering(agent);
    await expect(run({}, undefined, 'elsewhere/mine')).rejects.toMatchObject({ reason: 'model' });
    expect(agent.prompt).not.toHaveBeenCalled();
    expect(handles[0]!.stop.mock.calls).toHaveLength(1);
  });

  const reading = (currentValue: string) => ({ configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select',
    currentValue, options: [{ value: 'house', name: 'House' }, { value: 'mine', name: 'Mine' }] }] });

  it('takes the listed model the agent resolves an unlisted spelling to', async () => {
    const { agent, run } = setup((self) => {
      say(self, 'ok');
      return { stopReason: 'end_turn' };
    });
    offering(agent);
    agent.setSessionConfigOption.mockResolvedValue(reading('mine'));
    await expect(run({}, undefined, 'vendor-mine-5')).resolves.toEqual({ text: 'ok', model: 'Mine' });
  });

  it.each([
    ['hands an unlisted id straight back', 'vendor-mine-5', 'vendor-mine-5'],
    ['stays on another model than the listed one asked for', 'mine', 'house'],
  ])('sends nothing when the agent %s', async (_, wanted, answered) => {
    const { agent, run } = setup(() => ({ stopReason: 'end_turn' }));
    offering(agent);
    agent.setSessionConfigOption.mockResolvedValue(reading(answered));
    await expect(run({}, undefined, wanted)).rejects.toMatchObject({ reason: 'model' });
    expect(agent.prompt).not.toHaveBeenCalled();
  });

  it('sends nothing to an agent with no model setting when a model was asked for', async () => {
    const { agent, run } = setup(() => ({ stopReason: 'end_turn' }));
    await expect(run({}, undefined, 'mine')).rejects.toMatchObject({ reason: 'model' });
    expect(agent.prompt).not.toHaveBeenCalled();
  });
});
