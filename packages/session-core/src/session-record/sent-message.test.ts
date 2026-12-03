import { expect, it } from 'vitest';
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels';
import { sentMessageOf } from './sent-message';

const id = '11111111-1111-4111-8111-111111111111';
const chat = '22222222-2222-4222-8222-222222222222';
const file = '33333333-3333-4333-8333-333333333333';
const pinnedFile = `gugu-file://${file}?v=3`;

it.each([
  ['message_send', { file: pinnedFile }, 'A caption'],
  ['message_send', { file_path: 'note.txt' }, 'A caption'],
  ['message_send_file', { file_path: 'note.txt' }, undefined],
] as const)('projects a pinned %s attachment and its supported caption', (tool, args, caption) => {
  const message = sentMessageOf({
    kind: 'mcp-tool-call', id: 'call', seq: 1, toolCallId: 'call', title: tool, tool, server: 'gugu', status: 'done',
    rawInput: JSON.stringify({ chat_id: chat, text: 'A caption', ...args }),
    outputText: JSON.stringify({
      message_id: `msg:${id}`, source_link: `gugu-chat://${chat}/${id}`, file: pinnedFile,
      file_name: 'note.txt', size_bytes: 7, mime_type: 'text/plain',
    }),
  });
  expect(message).toMatchObject({
    id, chat_id: chat, content_type: 'attachment',
    file_item_id: file, file_version: 3,
    content: attachmentEnvelope('note.txt', 7, 'text/plain', caption),
  });
});
