import type { SessionUpdate } from '@agentclientprotocol/sdk/experimental/v2';
import { AcpTranscriptParser, decodeV2SessionUpdate } from '@gugu/session-core/acp';
import { codexReasoningText } from '@gugu/core/shared/reasoningText.mjs';
import { describe, expect, it, vi } from 'vitest';
import { createCodexSubagents } from './codex-subagents.mjs';

function apply(parser: AcpTranscriptParser, messages: Array<{ sessionId: string; update: SessionUpdate }>) {
  for (const { sessionId, update } of messages) {
    const event = decodeV2SessionUpdate(update);
    parser.pushEvent(sessionId === 'root' ? event : { kind: 'subagent_stream', subagentSessionId: sessionId, event });
  }
}

function rig() {
  const updates: Array<{ sessionId: string; update: SessionUpdate }> = [];
  const request = vi.fn(async () => ({}));
  const controller = createCodexSubagents({ rootId: () => 'root', emit: (update, sessionId) => updates.push({ update, sessionId }),
    request, reasoningText: codexReasoningText,
    itemTool: (item: Record<string, unknown>) => item.type === 'commandExecution' ? { title: item.command, kind: 'execute' } : null,
  });
  const send = (method: string, params: Record<string, unknown>) => controller.onNotification({ method, params });
  const launch = () => send('item/completed', { threadId: 'root', item: {
    type: 'subAgentActivity', id: 'spawn-call', kind: 'started', agentThreadId: 'child', agentPath: '/root/audit',
  } });
  return { controller, updates, request, send, launch };
}

describe('native Codex child-thread consumption', () => {
  it('replays child lifecycle once from its own turns, after loading its output', async () => {
    const r = rig();
    r.controller.replayItem({ type: 'subAgentActivity', id: 'spawn', kind: 'completed', agentThreadId: 'child', agentPath: '/root/audit' });
    const parser = new AcpTranscriptParser({ sessionId: 'parent' });
    apply(parser, r.updates);
    expect(parser.agents[0].status).toBe('running');
    r.request.mockResolvedValue({ thread: { id: 'child', turns: [{ id: 'child-turn', status: 'completed', items: [
      { type: 'agentMessage', id: 'answer', text: 'HISTORICAL_RESULT' },
    ] }] } });
    expect(r.updates.every(({ update }) => update.sessionUpdate !== ('tool_call_update' as string) && !('_meta' in update))).toBe(true);
    const before = r.updates.length;
    await r.controller.replayChildren();
    apply(parser, r.updates.slice(before));
    expect(parser.agents[0]).toMatchObject({ status: 'completed', output: 'HISTORICAL_RESULT', canCancel: false });
    expect(parser.activeTurn!.items.filter((item) => item.kind === 'subagent-done-tool-call')).toEqual([
      expect.objectContaining({ outputText: 'HISTORICAL_RESULT' }),
    ]);
  });

  it('routes child output, reasoning and tools into the shared subagent model, not root prose', () => {
    const r = rig(); r.launch();
    r.send('turn/started', { threadId: 'child', turn: { id: 'child-turn' } });
    r.send('item/agentMessage/delta', { threadId: 'child', itemId: 'a', delta: 'CHILD_RESULT' });
    r.send('item/reasoning/summaryTextDelta', { threadId: 'child', itemId: 'r', delta: 'CHILD_THOUGHT', summaryIndex: 0 });
    r.send('item/started', { threadId: 'child', item: { type: 'commandExecution', id: 'cmd', command: 'inspect files' } });
    r.send('item/completed', { threadId: 'child', item: { type: 'commandExecution', id: 'cmd', command: 'inspect files', status: 'completed' } });
    r.send('item/completed', { threadId: 'child', item: { type: 'agentMessage', id: 'a', text: 'CHILD_RESULT' } });
    r.send('turn/completed', { threadId: 'child', turn: { id: 'child-turn', status: 'completed' } });
    const parser = new AcpTranscriptParser({ sessionId: 'parent' });
    apply(parser, r.updates);
    const data = JSON.stringify({ history: parser.history, active: parser.activeTurn, agents: parser.agents });
    expect(data).toContain('CHILD_RESULT');
    expect(data).toContain('CHILD_THOUGHT');
    expect(parser.agents).toHaveLength(1);
    expect(parser.agents[0]).toMatchObject({ status: 'completed', output: 'CHILD_RESULT', reasoning: 'CHILD_THOUGHT' });
    const items = [...parser.history.flatMap((turn) => turn.items), ...(parser.activeTurn?.items ?? [])];
    expect(items.some((item) => item.kind === 'message')).toBe(false);
    // The child's own calls are on its registry entry, not inside the turn that launched it (#2500).
    const card = items.find((item) => item.kind === 'spawn-subagent-tool-call');
    expect(card && 'children' in card ? card.children ?? [] : []).toEqual([]);
    expect(parser.agents[0]!.steps).toEqual([expect.objectContaining({ toolCallId: 'cmd', status: 'done' })]);
  });

  it('uses only the known child turn for cancellation; no child can cancel the parent', async () => {
    const r = rig(); r.launch();
    await expect(r.controller.stop('root')).rejects.toThrow('no running turn');
    await expect(r.controller.stop('child')).rejects.toThrow('no running turn');
    r.send('turn/started', { threadId: 'child', turn: { id: 'child-turn' } });
    await r.controller.stop('child');
    expect(r.request).toHaveBeenCalledExactlyOnceWith('turn/interrupt', { threadId: 'child', turnId: 'child-turn' });
    r.send('turn/completed', { threadId: 'child', turn: { id: 'child-turn', status: 'interrupted' } });
    await expect(r.controller.stop('child')).rejects.toThrow('no running turn');
  });

  it('keeps new and legacy collaboration, nested ownership and unrelated threads separate', () => {
    const r = rig();
    expect(r.send('item/agentMessage/delta', { threadId: 'stranger', delta: 'NO' })).toBe(false);
    r.send('item/completed', { threadId: 'root', item: { type: 'collabAgentToolCall', id: 'old-call', tool: 'spawnAgent',
      senderThreadId: 'root', receiverThreadIds: ['child'], prompt: 'Audit permissions', model: 'worker-model', agentsStates: {} } });
    r.send('item/completed', { threadId: 'child', item: { type: 'subAgentActivity', id: 'nested-call', kind: 'started', agentThreadId: 'grandchild', agentPath: '/root/audit/nested' } });
    const parser = new AcpTranscriptParser({ sessionId: 'parent' });
    apply(parser, r.updates);
    expect(parser.agents).toHaveLength(2);
    const items = parser.activeTurn!.items;
    expect(items.filter((item) => item.kind === 'spawn-subagent-tool-call')).toHaveLength(1);
    expect(items[0]).toMatchObject({ model: 'worker-model' });
    // The nested launch is one of the child's calls; it is registered as a subagent of its own.
    expect(parser.agents.find((agent) => agent.subagentSessionId === 'child')!.steps)
      .toEqual([expect.objectContaining({ toolCallId: 'grandchild', kind: 'spawn-subagent-tool-call' })]);
  });

  it('names a child by its nickname, not by its task prompt or internal path', () => {
    const r = rig();
    const longPrompt = 'Audit every permission prompt in the settings pages and report the ones that block\nsecond line';
    r.send('item/completed', { threadId: 'root', item: { type: 'collabAgentToolCall', id: 'call', tool: 'spawnAgent',
      senderThreadId: 'root', receiverThreadIds: ['child'], prompt: longPrompt, agentsStates: {} } });
    const spawned = () => r.updates.map(n => n.update).filter(d => d.sessionUpdate === 'subagent_update' && 'title' in d).at(-1);
    // Before thread/started the list shows the first line of the task, shortened; the full prompt stays the task.
    expect(spawned()).toMatchObject({ title: 'Audit every permission prompt …', description: longPrompt });
    r.send('thread/started', { thread: { id: 'child', agentNickname: 'Ada', agentRole: 'worker',
      source: { subAgent: { thread_spawn: { parent_thread_id: 'root', agent_path: '/root/audit', agent_nickname: 'Ada' } } } } });
    expect(spawned()).toMatchObject({ title: 'Ada', description: longPrompt });
  });
  it('leaves follow-ups and waits on existing children to the parent turn as its own steps', () => {
    const r = rig(); r.launch();
    const interacted = { type: 'subAgentActivity', id: 'followup', kind: 'interacted', agentThreadId: 'child', agentPath: '/root/audit' };
    const wait = { type: 'collabAgentToolCall', id: 'wait', tool: 'wait', senderThreadId: 'root', receiverThreadIds: [], agentsStates: {} };
    expect(r.send('item/completed', { threadId: 'root', item: interacted })).toBe(false);
    expect(r.send('item/started', { threadId: 'root', item: { ...wait, status: 'inProgress' } })).toBe(false);
    expect(r.send('item/completed', { threadId: 'root', item: { ...wait, status: 'completed' } })).toBe(false);
    expect(r.controller.replayItem(interacted)).toBe(false);
    expect(r.controller.replayItem(wait)).toBe(false);
    // A follow-up to a child first seen here (launched before this process) is its card, not also a step.
    const older = { ...interacted, id: 'f2', agentThreadId: 'older', agentPath: '/root/older' };
    expect(r.send('item/started', { threadId: 'root', item: older })).toBe(true);
    expect(r.send('item/completed', { threadId: 'root', item: older })).toBe(true);
    // A launch is still the child's card, even before it names its receiver.
    expect(r.send('item/started', { threadId: 'root', item: { type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', receiverThreadIds: [] } })).toBe(true);
  });

  it('preserves request and model through standard child notifications and keeps native state authoritative', () => {
    const r = rig();
    r.send('item/completed', { threadId: 'root', item: { type: 'collabAgentToolCall', id: 'request',
      receiverThreadIds: ['child'], prompt: 'FULL_NATIVE_PROMPT', model: 'worker-model', agentsStates: {} } });
    r.send('turn/started', { threadId: 'child', turn: { id: 't1' } });
    r.send('turn/completed', { threadId: 'child', turn: { id: 't1', status: 'completed' } });
    const parser = new AcpTranscriptParser({ sessionId: 'parent' });
    apply(parser, r.updates);
    expect(parser.activeTurn?.items[0]).toMatchObject({ kind: 'spawn-subagent-tool-call',
      rawInput: 'FULL_NATIVE_PROMPT', model: 'worker-model', agentStatus: 'completed', canCancel: false });
    expect(parser.agents[0]).toMatchObject({ model: 'worker-model', status: 'completed' });
    expect(parser.config.modelOptions).toBeNull();
    expect(r.updates.every(({ update }) => !['subagent_spawned', 'subagent_stream', 'subagent_state_update'].includes(update.sessionUpdate))).toBe(true);
    const before = r.updates.length;
    r.send('turn/started', { threadId: 'child', turn: { id: 't2' } });
    apply(parser, r.updates.slice(before));
    expect(parser.agents[0]).toMatchObject({ status: 'running', canCancel: true });
  });

  it('registers an early grandchild when its parent becomes known', () => {
    const r = rig();
    expect(r.send('thread/started', {
      thread: {
        id: 'grandchild',
        agentNickname: 'Nested audit',
        source: { subAgent: { thread_spawn: { parent_thread_id: 'child' } } },
      },
    })).toBe(true);
    expect(r.updates).toEqual([]);

    r.launch();

    expect(r.updates).toEqual([
      { sessionId: 'root', update: expect.objectContaining({ sessionUpdate: 'subagent_update', sessionId: 'child' }) },
      { sessionId: 'child', update: expect.objectContaining({
        sessionUpdate: 'subagent_update', sessionId: 'grandchild', title: 'Nested audit',
      }) },
    ]);
  });

  it('adds a separator only when a streamed reasoning item moves to a new part', () => {
    const r = rig();
    r.launch();
    const before = r.updates.length;
    r.send('item/reasoning/textDelta', { threadId: 'child', itemId: 'r', contentIndex: 0, delta: 'First' });
    r.send('item/reasoning/textDelta', { threadId: 'child', itemId: 'r', contentIndex: 0, delta: ' part.' });
    r.send('item/reasoning/textDelta', { threadId: 'child', itemId: 'r', contentIndex: 1, delta: 'Second part.' });

    expect(r.updates.slice(before)).toEqual(
      ['First', ' part.', '\n\nSecond part.'].map((text) => ({
        sessionId: 'child',
        update: {
          sessionUpdate: 'agent_thought_chunk', messageId: 'r', content: { type: 'text', text },
        },
      })),
    );
  });

  it('clears the child turn and publishes failure on a thread system error', async () => {
    const r = rig();
    r.launch();
    r.send('turn/started', { threadId: 'child', turn: { id: 'child-turn' } });
    const before = r.updates.length;
    r.send('thread/status/changed', { threadId: 'child', status: { type: 'systemError' } });

    expect(r.updates.slice(before)).toEqual([
      { sessionId: 'root', update: {
        sessionUpdate: 'subagent_update', sessionId: 'child', capabilities: { cancel: null },
      } },
      { sessionId: 'child', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'error' } },
    ]);
    await expect(r.controller.stop('child')).rejects.toThrow('Codex child child has no running turn to interrupt');
    expect(r.request).not.toHaveBeenCalled();
  });
});
