import { expect, it } from 'vitest';
import type { ToolNode, TranscriptTurn } from './../model';
import { collectSubagentRoster } from './subagent-roster';

type Launch = Extract<ToolNode, { kind: 'spawn-subagent-tool-call' }>;

function launch(id: string, overrides: Partial<Launch> = {}): Launch {
  return { kind: 'spawn-subagent-tool-call', id, seq: 0, toolCallId: id, title: id, name: id, status: 'done', background: true, ...overrides };
}

function turn(items: TranscriptTurn['items'], startedAt?: number): TranscriptTurn {
  return { id: 'turn', seq: 0, initiator: 'user', items, startedAt };
}

function step(id: string, seq: number, status: ToolNode['status'], command = id): ToolNode {
  return { kind: 'execute-tool-call', id, seq, toolCallId: id, parentToolCallId: 'active', title: id, command, status };
}

it('filters replayed and nested launches while keeping explicit live registry status', () => {
  const historical = turn([launch('stale'), launch('reported-live', { agentStatus: 'running' })]);
  const active = turn([
    launch('active', { agentStartedAt: 125 }),
    launch('nested', { parentToolCallId: 'active', agentStatus: 'running' }),
    launch('failed', { status: 'error', agentStatus: 'running' }),
    launch('sync-complete', { background: false }),
  ], 100);
  expect(collectSubagentRoster([historical], active, 'Helper', 150).map(row => [row.id, row.elapsedMs])).toEqual([
    ['reported-live', 0], ['active@125', 25],
  ]);
});

it('lets registry steps replace stored copies and preserves a zero completion count', () => {
  const recorded = turn([launch('active', { children: [step('later', 8, 'done'), step('updated', 1, 'done', 'old')] })], 100);
  const roster = collectSubagentRoster([recorded], null, 'Helper', 150, [{
    toolCallId: 'active', completedSteps: 0, output: '', reasoning: 'checking',
    steps: [step('updated', 4, 'running', 'replacement')],
  }]);
  expect(roster).toMatchObject([{ completedSteps: 0, output: '', reasoning: 'checking', calls: [
    { toolCallId: 'updated', detail: 'replacement', status: 'running' },
    { toolCallId: 'later', status: 'done' },
  ] }]);
});

it('does not report a file change for a running child edit', () => {
  const child: ToolNode = { kind: 'patch-tool-call', id: 'child', title: 'Edit', seq: 1,
    toolCallId: 'child', parentToolCallId: 'active', status: 'running' };
  const active = turn([launch('active', { children: [child] })], 100);
  expect(collectSubagentRoster([], active, 'Helper', 150)[0].calls[0]).toMatchObject({ tally: { processing: 1 } });
});
