import { expect, it } from 'vitest';
import type { TranscriptItem, TranscriptTurn } from '../model';
import { withSentReplies, withSettledSentReplies } from './sent-replies';

const firstId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
const chat = 'team-chat';

function turn(...items: TranscriptItem[]): TranscriptTurn {
  return { id: 'turn', seq: 0, initiator: 'user', items };
}

function send(id: string, messageId: string, args: { text?: string; file?: string }, fileName?: string): TranscriptItem {
  return {
    kind: 'mcp-tool-call', id, seq: 1, toolCallId: id, title: 'message_send', server: 'gugu', tool: 'message_send', status: 'done',
    rawInput: JSON.stringify({ chat_id: chat, ...args }),
    outputText: JSON.stringify({ message_id: messageId, file_name: fileName }),
  };
}

it('keeps a chat send and matching direct output separate only in the all-destination projection', () => {
  const delivered = send('send', firstId, { text: 'The checks passed.' });
  const record = turn(
    { kind: 'message', id: 'prompt', seq: 0, role: 'user', text: '<gugu_delivery route="chat" chat="team-chat" msg="msg:33333333-3333-4333-8333-333333333333">\n<![CDATA[How did it go?]]>\n</gugu_delivery>' },
    delivered,
    { kind: 'message', id: 'answer', seq: 2, role: 'assistant', text: 'The checks passed.' },
  );

  expect(withSettledSentReplies(record)).toBe(record);
  const projection = withSettledSentReplies(record, { allDestinations: true });
  expect(projection.items.map(item => item.id)).toEqual(['prompt', 'send', `send:sent:${firstId}`, 'answer']);
  expect(projection.items[2]).toMatchObject({ kind: 'message', text: 'The checks passed.', sentChat: chat });
  expect(withSettledSentReplies(record, { allDestinations: true })).toBe(projection);
  expect(record.items).toHaveLength(3);
});

it('places a single file-group reply after its last receipt', () => {
  const record = turn(
    send('first', firstId, { file: 'gugu-file://first?v=1' }, 'one.txt'),
    send('second', secondId, { file: 'gugu-file://second?v=1' }, 'two.txt'),
    { kind: 'message', id: 'answer', seq: 2, role: 'assistant', text: 'Both files are attached.' },
  );

  const projection = withSentReplies(record);
  expect(projection.items.map(item => item.id)).toEqual(['first', 'second', `first:sent:${firstId}`, 'answer']);
  expect(projection.items[2]).toMatchObject({
    kind: 'message', text: 'one.txt\ntwo.txt',
    sentAttachments: [{ messageId: firstId, name: 'one.txt' }, { messageId: secondId, name: 'two.txt' }],
  });
});

it('leaves a preexisting reply as the only bubble for its receipt', () => {
  const record = turn(
    send('recorded', firstId, { text: 'Already projected.' }),
    { kind: 'message', id: `recorded:sent:${firstId}`, seq: 2, role: 'assistant', text: 'Already projected.' },
  );

  expect(withSentReplies(record, { allDestinations: true })).toBe(record);
});
