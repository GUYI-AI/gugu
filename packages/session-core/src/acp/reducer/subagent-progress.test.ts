import { decodeSessionUpdate } from '@gugu/session-core/acp';
import { expect, it } from 'vitest';

import { AcpTranscriptParser } from './index';
import { collectSubagentRoster } from '../../../../session-chat-ui/src/lib/subagent-roster';
import { createToolCallItem, finalizeItems, foldItem } from './item-fold';
import type { ToolNode } from '../models/turns';

it.each(['turn end', 'next user message', 'late parent content'] as const)(
  'keeps child tools running across %s until their own result arrives',
  (boundary) => {
    const p = new AcpTranscriptParser({ sessionId: 'parent' });
    p.pushEvent(decodeSessionUpdate({ sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: 'start child' } }));
    p.pushEvent(decodeSessionUpdate(({ sessionUpdate: 'subagent_spawned', subagentSessionId: 'child', name: 'Audit', background: true })));
    const childTool = (status: 'in_progress' | 'completed') => decodeSessionUpdate({
      sessionUpdate: 'subagent_stream', subagentSessionId: 'child', update: {
        sessionUpdate: 'tool_call_update', toolCallId: 'bash', status,
      },
    });
    p.pushEvent(decodeSessionUpdate(({ sessionUpdate: 'subagent_stream', subagentSessionId: 'child', update: {
      sessionUpdate: 'tool_call', toolCallId: 'bash', title: 'sleep 60', kind: 'execute', status: 'in_progress',
    } })));
    // A normal parent tool must still settle when its own turn ends.
    p.pushEvent(decodeSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 'parent-read', title: 'Read file', kind: 'read', status: 'in_progress' }));
    if (boundary === 'next user message') {
      p.pushEvent(decodeSessionUpdate({ sessionUpdate: 'user_message_chunk', messageId: 'u2', content: { type: 'text', text: 'next task' } }));
    } else {
      p.endTurn(100);
      if (boundary === 'late parent content') {
        p.pushTail({ kind: 'message', role: 'assistant', messageId: 'tail', text: 'parent finished' }, 101);
      }
    }
    const roster = () => collectSubagentRoster(p.history, p.activeTurn, 'Subagent', Date.now(), p.agents);
    expect(p.history[0].items.find((item) => item.kind === 'read-tool-call')).toMatchObject({ status: 'done' });
    expect(p.history[0].items.find((item) => item.kind === 'spawn-subagent-tool-call')).toMatchObject({ status: 'done' });
    expect(roster()[0]).toMatchObject({ completedSteps: 0, calls: [{ toolCallId: 'bash', status: 'running' }] });
    p.pushEvent(childTool('completed'));
    expect(roster()[0]).toMatchObject({ completedSteps: 1, calls: [{ toolCallId: 'bash', status: 'done' }] });
  }
);

it('preserves grouped, nested and finished child calls while settling parent groups', () => {
  const call = (toolCallId: string, status: 'running' | 'done' | 'error'): ToolNode => ({
    kind: 'read-tool-call', id: toolCallId, seq: 0, toolCallId, title: toolCallId, status,
  });
  const children: ToolNode[] = [{
    kind: 'tool-group', id: 'child-reads', seq: 0, label: 'Child reads', groupKind: 'read-batch', status: 'running',
    children: [call('running-read', 'running'), call('finished-read', 'done'), call('failed-read', 'error')],
  }, {
    kind: 'spawn-subagent-tool-call', id: 'nested-child', seq: 1, toolCallId: 'nested-child',
    title: 'Nested child', name: 'Nested child', status: 'done', children: [call('nested-read', 'running')],
  }];
  const settled = finalizeItems([{
    kind: 'spawn-subagent-tool-call', id: 'launch', seq: 0, toolCallId: 'launch',
    title: 'Launch', name: 'Launch', status: 'running', children,
  }, {
    kind: 'tool-group', id: 'parent-reads', seq: 1, label: 'Parent reads', groupKind: 'read-batch', status: 'running',
    children: [call('parent-read', 'running')],
  }], 100);
  expect(settled[0]).toMatchObject({ status: 'done', children });
  expect('children' in settled[0] && settled[0].children).toBe(children);
  expect(settled[1]).toMatchObject({ status: 'done', children: [{ status: 'done' }] });
});

it('native children retain progress after the parent moves on, and a follow-up reuses their identity', () => {
  const p = new AcpTranscriptParser({ sessionId: 'parent' });
  p.pushEvent(decodeSessionUpdate({ sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: 'first task' } }));
  p.pushEvent(decodeSessionUpdate({ sessionUpdate: 'subagent_spawned', subagentSessionId: 'child', name: 'Audit', background: true, capabilities: { cancel: true } }));
  p.pushEvent(decodeSessionUpdate({ sessionUpdate: 'user_message_chunk', messageId: 'u2', content: { type: 'text', text: 'second task' } }));
  p.pushEvent(decodeSessionUpdate({ sessionUpdate: 'subagent_stream', subagentSessionId: 'child', update: {
    sessionUpdate: 'tool_call', toolCallId: 'step', title: 'Inspect files', kind: 'read', status: 'completed',
  } }));
  p.pushEvent(decodeSessionUpdate({ sessionUpdate: 'subagent_stream', subagentSessionId: 'child', update: {
    sessionUpdate: 'agent_message_chunk', messageId: 'result', content: { type: 'text', text: 'OLD_RESULT' },
  } }));
  let roster = collectSubagentRoster(p.history, p.activeTurn, 'Subagent', Date.now(), p.agents);
  expect(roster).toHaveLength(1);
  expect(roster[0]).toMatchObject({ completedSteps: 1, canCancel: true });
  expect(p.activeTurn!.items).toHaveLength(1);
  p.pushEvent(decodeSessionUpdate({ sessionUpdate: 'subagent_state_update', subagentSessionId: 'child', state: 'completed' }));
  expect(collectSubagentRoster(p.history, p.activeTurn, 'Subagent', Date.now(), p.agents)).toHaveLength(0);
  p.pushEvent(decodeSessionUpdate({ sessionUpdate: 'subagent_state_update', subagentSessionId: 'child', state: 'running', canCancel: true }));
  roster = collectSubagentRoster(p.history, p.activeTurn, 'Subagent', Date.now(), p.agents);
  expect(roster).toHaveLength(1);
  expect(p.agents).toHaveLength(1);
  expect(p.agents[0].output).toBeUndefined();
});

it('child summaries are domain fields; opaque metadata cannot supply them in the reducer', () => {
  const p = new AcpTranscriptParser({ sessionId: 'parent' });
  p.pushEvent({ kind: 'subagent', toolCallId: 'launch', title: 'Child', status: 'in_progress',
    parentToolCallId: null, subagentSessionId: 'child' });
  p.pushEvent({ kind: 'subagent_stream', subagentSessionId: 'child', event: {
    kind: 'agent_state', source: 'agent', state: 'idle', stopReason: 'end_turn',
    summary: 'canonical answer', _meta: { summary: 'must stay opaque' },
  } });
  expect(p.agents[0].summary).toBe('canonical answer');
});

it('keeps subagent identity, start time and launch payload when a sparse result arrives', () => {
  const event = { kind: 'subagent', toolCallId: 'worker', parentToolCallId: null } as const;
  const silent = foldItem([], { ...event, status: 'completed', agentId: 'provider-only' }, 'turn', 10);
  expect(silent).toEqual([]);

  const launched = foldItem(silent, {
    ...event, status: null, inputSummary: 'Inspect the fixtures', rawInput: '{"scope":"fixtures"}',
    background: false, agentId: 'provider-id', canCancel: false, model: 'fixture-model',
  }, 'turn', 20);
  expect(launched).toMatchObject([{ kind: 'spawn-subagent-tool-call', title: '', name: '', status: 'running' }]);
  const identified = foldItem(launched, {
    ...event, status: 'in_progress', title: 'Audit', subagentSessionId: 'child',
  }, 'turn', 30);
  const finished = foldItem(identified, {
    ...event, status: 'completed', rawOutput: '{}', outputText: 'Checked two files',
  }, 'turn', 40);
  expect(finished).toHaveLength(1);
  expect(finished[0]).toMatchObject({
    id: launched[0].id, seq: launched[0].seq, toolCallId: 'worker', startedAt: 20,
    kind: 'spawn-subagent-tool-call', title: 'Audit', name: 'Audit', status: 'done',
    inputSummary: 'Inspect the fixtures', rawInput: '{"scope":"fixtures"}', model: 'fixture-model',
    background: false, canCancel: false, agentId: 'provider-id', subagentSessionId: 'child',
    rawOutput: '{}', outputText: 'Checked two files',
  });
});

it('folds specialized search, MCP and web rows under their parent in arrival order', () => {
  const parent = foldItem([], {
    kind: 'subagent', toolCallId: 'parent', title: 'Inspect', status: null, parentToolCallId: null,
  }, 'turn', 0);
  const searched = foldItem(parent, {
    kind: 'search', toolCallId: 'search', query: 'fixtures', matchCount: 0,
    parentToolCallId: 'parent', status: 'completed',
  }, 'turn', 1);
  const called = foldItem(searched, {
    kind: 'mcp_tool', toolCallId: 'mcp', tool: 'lookup', server: 'catalog', inputSummary: '',
    parentToolCallId: 'parent', status: 'failed',
  }, 'turn', 2);
  const fetched = foldItem(called, {
    kind: 'web_fetch', toolCallId: 'web', url: 'https://example.test/docs',
    parentToolCallId: 'parent', status: null,
  }, 'turn', 3);
  expect(fetched).toMatchObject([{ children: [
    { kind: 'search-tool-call', toolCallId: 'search', query: 'fixtures', matchCount: 0, status: 'done' },
    { kind: 'mcp-tool-call', toolCallId: 'mcp', tool: 'lookup', server: 'catalog', inputSummary: '', status: 'error' },
    { kind: 'web-fetch-tool-call', toolCallId: 'web', title: 'https://example.test/docs', status: 'running' },
  ] }]);
  const completed = foldItem(fetched, {
    kind: 'web_fetch', toolCallId: 'web', url: 'https://example.test/docs', title: 'Fixture docs',
    parentToolCallId: 'parent', status: 'completed',
  }, 'turn', 4);
  expect(completed).toMatchObject([{ children: [
    { toolCallId: 'search' }, { toolCallId: 'mcp' },
    { kind: 'web-fetch-tool-call', toolCallId: 'web', title: 'Fixture docs', pageTitle: 'Fixture docs', seq: 3, status: 'done' },
  ] }]);
});

it('classifies declared file deletions only when they identify a path', () => {
  const fields = {
    id: 'gone', seq: 2, toolCallId: 'delete', title: 'Delete',
    toolKind: 'delete_file', status: null, parentToolCallId: undefined,
  };
  expect(createToolCallItem({ ...fields, locations: [] })).toMatchObject({
    kind: 'unknown-tool-call', name: 'Delete', locations: [],
  });
  expect(createToolCallItem({ ...fields, locations: [{ path: '/fixture/obsolete.txt' }] })).toMatchObject({
    kind: 'patch-tool-call', locations: [{ path: '/fixture/obsolete.txt' }],
    contentBlocks: [{ type: 'diff', changes: [{ operation: 'delete', path: '/fixture/obsolete.txt' }], scope: 'unknown' }],
  });
});
