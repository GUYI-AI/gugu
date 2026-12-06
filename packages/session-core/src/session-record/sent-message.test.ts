import { expect, it } from 'vitest';
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels';
import { sentMessageOf } from './sent-message';

const id = '11111111-1111-4111-8111-111111111111';
const chat = '22222222-2222-4222-8222-222222222222';
const file = '33333333-3333-4333-8333-333333333333';
const fileLink = `gugu-file://${file}`;

it.each([
  ['message_send', { file: fileLink }, 'A caption'],
  ['message_send', { file_path: 'note.txt' }, 'A caption'],
  ['message_send_file', { file_path: 'note.txt' }, undefined],
] as const)('projects a %s attachment and its supported caption', (tool, args, caption) => {
  const message = sentMessageOf({
    kind: 'mcp-tool-call', id: 'call', seq: 1, toolCallId: 'call', title: tool, tool, server: 'gugu', status: 'done',
    rawInput: JSON.stringify({ chat_id: chat, text: 'A caption', ...args }),
    outputText: JSON.stringify({
      message_id: `msg:${id}`, source_link: `gugu-chat://${chat}/${id}`, file: fileLink,
      file_name: 'note.txt', size_bytes: 7, mime_type: 'text/plain',
    }),
  });
  expect(message).toMatchObject({
    id, chat_id: chat, content_type: 'attachment',
    file_item_id: file,
    content: attachmentEnvelope('note.txt', 7, 'text/plain', caption),
  });
});

it.each([[' A line\n', ' A line\n'], [' \n', null], [42, null]] as const)('projects a text send with input %j', (text, expected) => {
  const message = sentMessageOf({
    kind: 'mcp-tool-call', id: 'call', seq: 1, toolCallId: 'call', title: 'message_send',
    tool: 'message_send', server: 'gugu', status: 'done',
    rawInput: JSON.stringify({ chat_id: chat, text }),
    outputText: `sent (id=msg:${id}, link=gugu-chat://${chat}/${id})`,
  });
  if (expected === null) expect(message).toBeNull();
  else expect(message).toMatchObject({ id, chat_id: chat, content: expected, content_type: 'text' });
});

// An agent may name a group by its public number (the delivery envelope's `chat=`); the message is in the chat the
// server resolved, which the receipt links. A message link is built from that chat id, never from the number.
it.each([
  ['a public number, a linked receipt', '238301', `sent (id=msg:${id}, link=gugu-chat://${chat}/${id})`, chat],
  ['a public number, a linked receipt and a delivery note', '238301', `sent (id=msg:${id}, link=gugu-chat://${chat}/${id}); not verified`, chat],
  ['a chat id, a receipt from before the link', chat, `sent (id=msg:${id})`, null],
  ['a public number, a receipt from before the link', '238301', `replied (id=msg:${id})`, null],
] as const)('draws a text send to %s in the resolved chat', (_case, chatId, outputText, expected) => {
  const message = sentMessageOf({
    kind: 'mcp-tool-call', id: 'call', seq: 1, toolCallId: 'call', title: 'message_send',
    tool: 'message_send', server: 'gugu', status: 'done',
    rawInput: JSON.stringify({ chat_id: chatId, text: `see msg:${id}` }), outputText,
  });
  if (expected === null) expect(message).toBeNull();
  else expect(message).toMatchObject({ id, chat_id: expected, content_type: 'text' });
});
