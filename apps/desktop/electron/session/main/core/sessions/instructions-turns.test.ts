import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp';

const forget = vi.hoisted(() => vi.fn());
vi.mock('@gugu/core/local/agent/agentInstructions', () => ({ forgetInstructionsTold: forget }));
vi.mock('@main/core/sessionpage/sessionpage-session-agent', () => ({
  guguAgentUserIdForSession: vi.fn(async (sessionId: string) => sessionId === 'unbound' ? null : `agent-of-${sessionId}`),
}));

const { forgetInstructionsAfterCompaction } = await import('./instructions-turns');

const compaction = (compactionId: string, status = 'completed') => ({ kind: 'compaction', id: `t:compaction:${compactionId}`, seq: 1, compactionId, status, summary: '' });
const turn = (...items: unknown[]) => ({ id: 't', items }) as unknown as TranscriptTurn;

describe('a compaction in a harness without a SessionStart hook', () => {
  beforeEach(() => forget.mockClear());

  it('makes the next delivery tell the instructions again, once per compaction', async () => {
    await forgetInstructionsAfterCompaction({ sessionId: 's1', providerId: 'qwen', source: 'live', turn: turn(compaction('c1')) });
    await forgetInstructionsAfterCompaction({ sessionId: 's1', providerId: 'qwen', source: 'revision', turn: turn(compaction('c1')) });
    await forgetInstructionsAfterCompaction({ sessionId: 's1', providerId: 'qwen', source: 'live', turn: turn(compaction('c1')) });
    await forgetInstructionsAfterCompaction({ sessionId: 's1', providerId: 'qwen', source: 'live', turn: turn({ kind: 'tool-group', children: [compaction('c2')] }) });
    expect(forget.mock.calls).toEqual([['agent-of-s1'], ['agent-of-s1']]);
  });

  it('leaves hook harnesses, replays, unfinished compactions and sessions with no agent alone', async () => {
    await forgetInstructionsAfterCompaction({ sessionId: 's2', providerId: 'claude', source: 'live', turn: turn(compaction('c1')) });
    await forgetInstructionsAfterCompaction({ sessionId: 's2', providerId: 'codex', source: 'live', turn: turn(compaction('c2')) });
    await forgetInstructionsAfterCompaction({ sessionId: 's2', providerId: 'qwen', source: 'replay', turn: turn(compaction('c3')) });
    await forgetInstructionsAfterCompaction({ sessionId: 's2', providerId: 'qwen', source: 'live', turn: turn(compaction('c4', 'in_progress')) });
    await forgetInstructionsAfterCompaction({ sessionId: 'unbound', providerId: 'qwen', source: 'live', turn: turn(compaction('c5')) });
    expect(forget).not.toHaveBeenCalled();
  });
});
