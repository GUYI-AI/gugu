import { expect, it } from 'vitest';
import { confirmedStickerReceipt } from '@gugu/core/shared/ui/stickerExpressions';
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels';
import { sentChatMessagesOf } from './sent-message';
import { agentSendOf } from './reply-process';

const id = '11111111-1111-4111-8111-111111111111';
const chat = '22222222-2222-4222-8222-222222222222';
const file = '33333333-3333-4333-8333-333333333333';
const fileLink = `gugu-file://${file}`;

const frame = 'Wall time: 0.2440 seconds\nOutput:\n';
const receipt = `replied (id=msg:${id}, link=gugu-chat://${chat}/${id})`;
const blocks = JSON.stringify([{ type: 'text', text: receipt }]);

it.each([
  ['message_send', { file: fileLink }, 'A caption'],
  ['message_send', { file_path: 'note.txt' }, 'A caption'],
  ['message_send_file', { file_path: 'note.txt' }, undefined],
] as const)('projects a %s attachment and its supported caption', (tool, args, caption) => {
  const [message] = sentChatMessagesOf({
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
  const [message] = sentChatMessagesOf({
    kind: 'mcp-tool-call', id: 'call', seq: 1, toolCallId: 'call', title: 'message_send',
    tool: 'message_send', server: 'gugu', status: 'done',
    rawInput: JSON.stringify({ chat_id: chat, text }),
    outputText: `sent (id=msg:${id}, link=gugu-chat://${chat}/${id})`,
  });
  if (expected === null) expect(message).toBeUndefined();
  else expect(message).toMatchObject({ id, chat_id: chat, content: expected, content_type: 'text' });
});

// An agent may name a group by its public number (the delivery envelope's `chat=`); the message is in the chat the
// server resolved, which the receipt links. A message link is built from that chat id, never from the number.
it.each([
  ['a public number, a linked receipt', '238301', `sent (id=msg:${id}, link=gugu-chat://${chat}/${id})`, chat],
  ['a Codex reply', '238301', frame + blocks, chat],
  ['a truncated Codex result', '238301', frame + blocks.slice(0, -1), null],
  ['a failed send quoting a receipt', '238301', frame + JSON.stringify([{ type: 'text', text: 'failed: ' + receipt }]), null],
  ['a public number, a linked receipt and a delivery note', '238301', `sent (id=msg:${id}, link=gugu-chat://${chat}/${id}); not verified`, chat],
  ['a chat id, a receipt from before the link', chat, `sent (id=msg:${id})`, null],
  ['a public number, a receipt from before the link', '238301', `replied (id=msg:${id})`, null],
] as const)('draws a text send to %s in the resolved chat', (_case, chatId, outputText, expected) => {
  const [message] = sentChatMessagesOf({
    kind: 'mcp-tool-call', id: 'call', seq: 1, toolCallId: 'call', title: 'message_send',
    tool: 'message_send', server: 'gugu', status: 'done',
    rawInput: JSON.stringify({ chat_id: chatId, text: `see msg:${id}` }), outputText,
  });
  if (expected === null) expect(message).toBeUndefined();
  else expect(message).toMatchObject({ id, chat_id: expected, content_type: 'text' });
});

it('projects a send of several files as each file\'s message, its caption on the last, and no text message', () => {
  const second = '44444444-4444-4444-8444-444444444444';
  const send = {
    kind: 'mcp-tool-call' as const, id: 'call', seq: 1, toolCallId: 'call', title: 'message_send', tool: 'message_send', server: 'gugu', status: 'done' as const,
    rawInput: JSON.stringify({ chat_id: chat, text: 'Both', files: [{ file_path: 'a.txt' }, { file_path: 'b.txt' }] }),
    outputText: JSON.stringify({ status: 'sent', message_id: `msg:${second}`, source_link: `gugu-chat://${chat}/${second}`, files: [
      { message_id: `msg:${id}`, file_name: 'a.txt', file: fileLink, size_bytes: 1, mime_type: 'text/plain' },
      { message_id: `msg:${second}`, file_name: 'b.txt', size_bytes: 2, mime_type: 'text/plain' },
    ] }),
  };
  expect(sentChatMessagesOf(send).map((message) => [message.id, message.content_type, message.content])).toEqual([
    [id, 'attachment', attachmentEnvelope('a.txt', 1, 'text/plain', undefined)],
    [second, 'attachment', attachmentEnvelope('b.txt', 2, 'text/plain', 'Both')],
  ]);
  expect(agentSendOf(send)).toBeNull();
});

it.each([{ sticker_name: 'Cat' }, { reuse_sticker_from: 'msg:source' }])(
  'projects the confirmed sticker send %j as the same attachment, not as its caption', (args) => {
    const row = { id, chat_id: chat, file_item_id: file, content_type: 'attachment', is_sticker: true,
      content: attachmentEnvelope('cat.webp', 42, 'image/webp') };
    const input = { kind: 'mcp-tool-call' as const, id: 'call', seq: 1, toolCallId: 'call', title: 'Send',
      tool: 'message_send', server: 'gugu', status: 'done' as const,
      rawInput: JSON.stringify({ ...args, text: 'My caption' }) };
    const receipt = { message_id: `msg:${id}`, file: fileLink, ...confirmedStickerReceipt(row) };
    expect(sentChatMessagesOf({ ...input, outputText: JSON.stringify(receipt) })).toMatchObject([{
      id, chat_id: chat, content_type: 'attachment', file_item_id: file, is_sticker: true,
      content: attachmentEnvelope('cat.webp', 42, 'image/webp', 'My caption'),
    }]);
    // An old receipt and a tool argument do not invent a historically absent flag.
    for (const source of [{ ...row, is_sticker: undefined }, { ...row, is_sticker: false },
      { ...row, is_sticker: 'true' }, { ...row, content_type: 'text' }]) {
      const parsed = confirmedStickerReceipt(source);
      expect(parsed).toBeUndefined();
      expect(sentChatMessagesOf({ ...input, outputText: JSON.stringify({ message_id: `msg:${id}`, file: fileLink, ...parsed }) })
        .some(message => message.is_sticker === true)).toBe(false);
    }
  },
);
