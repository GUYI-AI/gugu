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

it('names an MCP call its vendor reports only by server and an `@<server>/<tool>` title (Kiro 3.8) by the MCP name', () => {
  // As kiro-cli 3.8.2 streams a loaded Gugu tool's call (mac1, 2026-12-06).
  const call = { sessionUpdate: 'tool_call', toolCallId: 't1', title: '@gugu/message_send', kind: 'other', status: 'pending',
    rawInput: { chat_id: 'c', text: 'hi' }, _meta: { kiro: { serverName: 'gugu', toolOrigin: 'default' } } };
  expect(decodeSessionUpdate(call)).toMatchObject({ kind: 'tool_call', title: '@gugu/message_send', toolName: 'mcp__gugu__message_send' });
  // Its proxy's own steps carry no server: they keep their display titles and no name.
  const proxy = { ...call, toolCallId: 't0', title: 'Tool Call', _meta: { kiro: { toolOrigin: 'default' } } };
  expect(decodeSessionUpdate(proxy)).not.toHaveProperty('toolName');
});
