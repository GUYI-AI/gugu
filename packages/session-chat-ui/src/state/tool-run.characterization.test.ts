import { expect, it } from 'vitest';
import type { ChatItem } from '../model';
import { tallyToolRun, toolRunCategory, type ToolRunCategory } from './tool-run';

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
