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
    send('first', firstId, { file: 'gugu-file://first' }, 'one.txt'),
    send('second', secondId, { file: 'gugu-file://second' }, 'two.txt'),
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

const delivery = (id: string, messageId: string): TranscriptItem => ({
  kind: 'message', id, seq: 0, role: 'user',
  text: `<gugu_delivery route="chat" from_id="user:alice" chat="team-chat" chat_kind="group" msg="msg:${messageId}">\n<![CDATA[Any news?]]>\n</gugu_delivery>`,
});

it('reads each send against the input before it and places its bubble after the row that holds it', () => {
  const thirdId = '33333333-3333-4333-8333-333333333333';
  const fourthId = '44444444-4444-4444-8444-444444444444';
  const reply = (id: string, messageId: string, to: string) => ({
    ...send(id, messageId, { text: `Reply from ${id}.` }),
    rawInput: JSON.stringify({ chat_id: chat, text: `Reply from ${id}.`, reply_to_message_id: `msg:${to}` }),
  }) as TranscriptItem;
  const record = turn(
    delivery('first-input', thirdId),
    { kind: 'tool-group', id: 'batch', seq: 1, label: 'Batch', groupKind: 'read-batch', status: 'done', children: [reply('nested', firstId, thirdId)] } as TranscriptItem,
    delivery('second-input', fourthId),
    reply('late', secondId, fourthId),
  );

  const projection = withSentReplies(record, { allDestinations: true });
  expect(projection.items.map(item => item.id)).toEqual(
    ['first-input', 'batch', `nested:sent:${firstId}`, 'second-input', 'late', `late:sent:${secondId}`]);
  expect(projection.items[2]).toMatchObject({ sentAddresses: { chatKind: 'group', recipients: ['user:alice'], replyTo: { messageId: `msg:${thirdId}` } } });
  expect(projection.items[5]).toMatchObject({ sentAddresses: { chatKind: 'group', recipients: ['user:alice'], replyTo: { messageId: `msg:${fourthId}` } } });
});

it('walks a running turn a fixed number of times, however many messages it has sent', () => {
  const walks = (sends: number, options: { allDestinations: boolean }) => {
    let count = 0;
    const record = turn(delivery('input', firstId), ...Array.from({ length: sends }, (_, index) =>
      send(`send-${index}`, `${String(index).padStart(8, '0')}-2222-4222-8222-222222222222`, { text: `Update ${index}.` })));
    const watched = new Proxy(record, {
      get(target, key, receiver) {
        if (key === 'items') count += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    expect(withSentReplies(watched, options).items).toHaveLength(1 + sends * 2);
    return count;
  };

  for (const allDestinations of [true, false]) expect(walks(40, { allDestinations })).toBe(walks(4, { allDestinations }));
});
