// @vitest-environment jsdom
import { expect, it } from 'vitest';
import type { ToolNode } from '@session-chat/model';
import { conversationStepData } from './conversation-step.def';

type Launch = Extract<ToolNode, { kind: 'spawn-subagent-tool-call' }>;
const launch = (agentStatus: Launch['agentStatus']): Launch => ({
  kind: 'spawn-subagent-tool-call', id: 'launch', seq: 0, toolCallId: 'launch', title: 'Compare changelog',
  name: 'Compare changelog', status: 'done', background: true, ...(agentStatus ? { agentStatus } : {}),
});
const stateOf = (item: Launch) => conversationStepData(item, (key) => key).stateLabel;

it('never follows a launch with how the subagent ended: its own done row says that', () => {
  for (const ended of ['completed', 'failed', 'stopped'] as const) expect(stateOf(launch(ended)), ended).toBeNull();
});

it('says a lost subagent lost contact, since no done row will ever speak for it', () => {
  expect(stateOf(launch('lost'))).toBe('transcript.subagentLost');
});

it('still says a launch moved to the background while that subagent runs', () => {
  expect(stateOf(launch('running'))).toBe('transcript.processStepBackground');
  expect(stateOf(launch(undefined))).toBe('transcript.processStepBackground');
});
