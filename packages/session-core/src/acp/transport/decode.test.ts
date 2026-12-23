import { expect, it } from 'vitest';
import { decodeSessionUpdate } from './decode';

const text = { type: 'text', text: 'chunk' };
const image = { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' };

it.each([
  ['user_message_chunk', 'user-id', text, { kind: 'message', role: 'user', text: 'chunk', steering: true }],
  ['agent_message_chunk', 'agent-id', text, { kind: 'message', role: 'assistant', text: 'chunk' }],
  ['agent_thought_chunk', undefined, image, { kind: 'thinking', text: '' }],
] as const)('appends %s with its own role and metadata', (sessionUpdate, messageId, content, expected) => {
  expect(decodeSessionUpdate({ sessionUpdate, messageId, content, _meta: { guguSteering: true } })).toEqual({
    ...expected,
    messageId: messageId ?? null,
    content: [content],
    contentMode: 'append',
  });
});

// gugu-dev#2927: the claude adapter's compaction id is its `compacting` status frame's uuid, in no transcript; the terminal
// update names the transcript line that records the compaction.
it.each([
  [{ '_claude/transcriptUuid': 'boundary-line' }, { recordId: 'boundary-line' }],
  [{ '_claude/transcriptUuid': '' }, {}],
  [undefined, {}],
] as const)('reads the record line a compaction update names (%j)', (meta, expected) => {
  expect(decodeSessionUpdate({ sessionUpdate: 'compaction_update', compactionId: 'status-uuid', status: 'completed', ...(meta ? { _meta: meta } : {}) } as never))
    .toEqual({ kind: 'compaction', compactionId: 'status-uuid', status: 'completed', ...expected });
});
