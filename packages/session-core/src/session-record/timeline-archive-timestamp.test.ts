import { expect, it } from 'vitest';
import { AcpTranscriptParser } from '../acp/reducer/parser';
import type { SessionRecordSource } from './contract';
import { createSessionTimeline } from './timeline';
import type { FoldCheckpoint } from './turn-fold';

it('does not record recent child actions without a timestamp after restoring a checkpoint', async () => {
  const parser = new AcpTranscriptParser({ sessionId: 'session' });
  parser.pushEvent({ kind: 'message', role: 'user', messageId: 'prompt', text: 'Inspect', content: [] }, 10);
  parser.pushEvent({ kind: 'subagent', toolCallId: 'launch', title: 'Child', status: 'in_progress',
    parentToolCallId: null, subagentSessionId: 'child' }, 10);
  parser.pushEvent({ kind: 'subagent_stream', subagentSessionId: 'child', event: {
    kind: 'tool_call', toolCallId: 'inspect', title: 'Inspect files', toolKind: 'read', status: 'completed',
    parentToolCallId: null, locations: [],
  } }, 10);
  const source: SessionRecordSource = {
    locator: { harness: 'codex', providerSessionId: 'record', roots: [] },
    async start() {},
    async resumePoint() { return { data: null, fingerprint: 'record' }; },
    stop() {},
  };
  const initial = await createSessionTimeline(source, { sessionId: 'session', now: () => 100 });
  const previous = { id: 'previous', name: 'Bash', at: 80 };
  try {
    const checkpoint = { ...await initial.archive!(), parser: parser.snapshotState(), recentActions: [previous] };
    const restoredCheckpoint: FoldCheckpoint = JSON.parse(JSON.stringify(checkpoint, (key, value: unknown) =>
      key === 'lastAt' || (key === 'at' && value === 10) ? undefined : value,
    ));
    const restored = await createSessionTimeline(source, { sessionId: 'session', now: () => 100, checkpoint: restoredCheckpoint });
    try {
      expect((await restored.archive!())?.recentActions).toEqual([previous]);
    } finally {
      restored.dispose();
    }
  } finally {
    initial.dispose();
  }
});
