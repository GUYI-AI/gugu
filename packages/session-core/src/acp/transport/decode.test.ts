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
