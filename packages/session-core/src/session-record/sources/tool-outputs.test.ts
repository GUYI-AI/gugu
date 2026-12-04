import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '../../acp/models/turns';
import type { RecordEntry } from '../contract';
import type { DisplayTurn } from '../display-contract';
import { projectLateToolOutputs } from '../timeline';
import { heldOutput, locateToolOutputs } from './tool-outputs';

const large = 'output line\n'.repeat(400);
const update = (toolCallId: string): RecordEntry => ({ key: `k-${toolCallId}`, event: { kind: 'tool_update', toolCallId, outputText: large } } as RecordEntry);

describe('where a large tool output is left in the record', () => {
  it('leaves it inline when the record cannot be read back there', () => {
    const line = JSON.stringify({ output: large });
    const at = (path: string, start: number) => {
      const entries = [update('call')];
      locateToolOutputs(entries, line, start, path);
      return entries[0].outputOrigin;
    };
    expect(at('/r/rollout.jsonl', 300 * 1024 * 1024)).toMatchObject({ start: 300 * 1024 * 1024, bytes: Buffer.byteLength(line) });
    expect(at('/r/rollout.jsonl.zst', 1024)).toMatchObject({ start: 1024 });
    // A `.zst` archive is decoded from its start to reach a line: past 128 MB it is not read back.
    expect(at('/r/rollout.jsonl.zst', 129 * 1024 * 1024)).toBeUndefined();
  });

  it('takes it out only of a successful call whose card alone draws it', () => {
    const origin = { start: 0, bytes: 10, outputText: heldOutput(large)! };
    const tool = (kind: string, status: string, extra: object = {}) =>
      ({ kind, id: `${kind}-${status}`, toolCallId: 'call', status, outputText: large, ...extra }) as unknown as TranscriptItem;
    const project = (item: TranscriptItem) => {
      const row = { turn: { id: 't', seq: 0, items: [item] } } as unknown as DisplayTurn;
      return projectLateToolOutputs(row, { ...update('call'), outputOrigin: origin }).turn.items[0] as Record<string, unknown>;
    };
    expect(project(tool('execute-tool-call', 'done'))).toMatchObject({ outputRecord: origin });
    expect(project(tool('execute-tool-call', 'done'))).not.toHaveProperty('outputText');
    expect(project(tool('mcp-tool-call', 'done', { tool: 'search' }))).toHaveProperty('outputRecord');
    for (const kept of [
      tool('execute-tool-call', 'error'), // its output is the reason line
      tool('spawn-subagent-tool-call', 'done'), // the subagent card's result
      tool('patch-tool-call', 'done'),
      tool('mcp-tool-call', 'done', { tool: 'transcribe_audio' }), // a receipt the transcription tile reads
    ]) {
      expect(project(kept)).toHaveProperty('outputText', large);
      expect(project(kept)).not.toHaveProperty('outputRecord');
    }
  });
});
