import { textFilePatch } from '@gugu/session-core/lib';
import { defaultChatTranslator } from '../localization';
import { expect, it } from 'vitest';
import type { ChatItem } from '../model';
import { tallyToolRun, toolRunCategory, toolRunLabel, type ToolRunCategory } from './tool-run';

const call = { id: 'call', seq: 1, toolCallId: 'call', title: 'Tool outcome', status: 'done' } as const;

it('treats the same delivered chat message as speech in the classic layout and a tool in the conversation layout', () => {
  const send: ChatItem = {
    ...call, kind: 'mcp-tool-call', server: 'gugu', tool: 'message_send',
    rawInput: JSON.stringify({ chat_id: 'chat', text: 'The checks passed.' }),
    outputText: 'sent (id=msg:11111111-1111-4111-8111-111111111111)',
  };
  expect(toolRunCategory(send)).toBeNull();
  expect(toolRunCategory(send, true)).toBe('mcp');
  expect(toolRunCategory({ ...send, status: 'error' })).toBe('mcp');
});

it.each<['completed' | 'failed' | 'stopped', ToolRunCategory, ToolRunCategory]>([
  ['completed', 'subagentDone', 'commandDone'],
  ['failed', 'subagentFailed', 'commandFailed'],
  ['stopped', 'subagentStopped', 'commandStopped'],
])('keeps %s background outcomes distinct in both layouts', (outcome, agentCategory, commandCategory) => {
  const agent: ChatItem = { ...call, kind: 'subagent-done-tool-call', name: 'Worker', agentId: 'worker', launchToolCallId: 'launch-agent', outcome };
  const command: ChatItem = { ...call, kind: 'background-command-done-tool-call', name: 'Tests', launchToolCallId: 'launch-command', outcome };
  expect(tallyToolRun([agent, command])).toEqual({ [agentCategory]: 1, [commandCategory]: 1 });
  expect(tallyToolRun([agent, command], true)).toEqual({ [agentCategory]: 1, [commandCategory]: 1 });
});

const edit = { ...call, kind: 'patch-tool-call' as const, contentBlocks: [textFilePatch('a.ts', null, 'a')] };
const summary = (...items: ChatItem[]) => toolRunLabel(tallyToolRun(items, true), defaultChatTranslator);

it('does not claim file changes while processing or waiting for an answer', () => {
  expect(summary({ ...edit, status: 'running' })).toBe('Processing…');
  expect(summary({ kind: 'diff', id: 'ask', status: 'done', awaitingPermission: true, patches: [...edit.contentBlocks] })).toBe('Processing…');
});

it('counts successful paths once across batches and operations, never failed attempts', () => {
  const multi = { ...edit, contentBlocks: [...edit.contentBlocks, textFilePatch('b.ts', null, 'b')] };
  expect(summary(multi)).toBe('Edited 2 files');
  expect(summary(multi, { kind: 'tool-group', groupKind: 'read-batch', id: 'group', label: 'batch', seq: 2,
    status: 'done', children: [{ ...edit }] },
    { kind: 'file-op', id: 'op', op: 'move', status: 'done', ops: [{ path: 'a.ts' }, { path: 'c.ts' }] },
    { ...edit, status: 'error' })).toBe('Edited 3 files');
});

it('does not invent a file for a failed or pathless action', () => {
  expect(summary({ ...edit, status: 'error' })).toBe('Operation failed');
  expect(summary({ ...edit, contentBlocks: [] })).toBe('Operation');
});

it('does not treat an unresolved answer as a successful edit even if the patch already arrived', () => {
  expect(toolRunLabel(tallyToolRun([edit], true, new Set(['call'])), defaultChatTranslator)).toBe('Processing…');
  expect(toolRunLabel(tallyToolRun([edit], true, new Set(['other'])), defaultChatTranslator)).toBe('Edited 1 file');
});
