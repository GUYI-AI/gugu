import { expect, it } from 'vitest';
import { messageQuoteText } from '@gugu/core/shared/ui/messageQuote';
import { conversationLink } from '@gugu/core/shared/ui/guguLink';
import type { ChatMessage, TranscriptTurn } from '@session-chat/model';
import { conversationMessages, type ConversationProjectionCache } from './conversation-messages';

const group = '11111111-1111-4111-8111-111111111111';

it.each([
  ['group-alias', { chatId: group }],
  ['unknown-destination', {}],
] as const)('resolves quoted sent text with destination %s', (sentChat, destination) => {
  const sent = { kind: 'message', seq: 0, id: 'tool:sent:sent-id', role: 'assistant', text: 'Original', sentChat } satisfies ChatMessage;
  const reply = { kind: 'message', seq: 1, id: 'reply', role: 'assistant', text: 'Reply', sentReplyTo: 'sent-id' } satisfies ChatMessage;
  const delivery = {
    kind: 'message', seq: 2, id: 'delivery', role: 'user',
    text: `<gugu_delivery route="chat" chat="group-alias" chat_kind="group" source_link="${conversationLink(group)}"><![CDATA[Later group message]]></gugu_delivery>`,
  } satisfies ChatMessage;
  const turn: TranscriptTurn = { id: 'turn', seq: 0, initiator: 'agent', items: [sent, reply, delivery] };

  const [projected] = conversationMessages([turn]);
  expect(projected!.items[1]).toHaveProperty('conversationReply', {
    itemId: sent.id,
    messageId: 'sent-id',
    text: 'Original',
    self: true,
    ...destination,
  });
});


it('keeps unrelated turns across edits and invalidates surviving quotes on prepend, removal and source changes', () => {
  const turn = (id: string, text: string, sentReplyTo?: string): TranscriptTurn => ({
    id, seq: 0, initiator: 'agent', items: [{ kind: 'message', seq: 0, role: 'assistant', id, text, ...(sentReplyTo ? { sentReplyTo } : {}) }],
  });
  const cache: ConversationProjectionCache = new WeakMap();
  const reply = turn('reply', 'reply', 'source');
  const other = turn('other', 'independent');
  const source = turn('source', 'old');
  const replacement = turn('source', 'new');
  const sequences = [[reply, other], [source, reply, other], [other, reply, source, replacement],
    [source, other, reply], [reply, other]];
  let previousOther, previousReply;
  for (const input of sequences) {
    const result = conversationMessages(input, cache);
    expect(result).toEqual(conversationMessages(input));
    const at = (id: string) => result[input.findIndex(turn => turn.id === id)];
    if (previousOther) expect(at('other')).toBe(previousOther);
    if (previousReply) expect(at('reply')).not.toBe(previousReply);
    previousOther = at('other');
    previousReply = at('reply');
  }
});

it('keeps the id of a quoted message the transcript does not hold, for the host to read it by', () => {
  const reply = { kind: 'message', seq: 0, id: 'tool:sent:reply', role: 'assistant', text: 'Reply', sentReplyTo: 'elsewhere' } satisfies ChatMessage;
  const [projected] = conversationMessages([{ id: 'turn', seq: 0, initiator: 'agent', items: [reply] }]);
  expect(projected!.items[0]).toHaveProperty('conversationReply', { itemId: 'elsewhere', messageId: 'elsewhere', text: '', unloaded: true });
});

it('shows each numbered quote at its own source and keeps the prompt and existing comments separate', () => {
  const first = { kind: 'session', sessionId: 'task', itemId: 'a' } as const;
  const second = { ...first, itemId: 'b' };
  const text = messageQuoteText(first, 'same', 'Agent', 1) + messageQuoteText(second, 'same', 'Agent', 2) + 'question';
  const note = { number: 1, target: 'file', comment: 'check this', promptText: 'check this' };
  const [turn] = conversationMessages([{ id: 't', seq: 1, initiator: 'user', items: [
    { kind: 'message', seq: 0, role: 'user', id: 'ask', text, annotations: [note] },
  ] }]);
  expect(turn!.items[0]).toMatchObject({ text: 'question', annotations: [
    { source: { ...first, excerpt: '1. same' } },
    { source: { ...second, excerpt: '2. same' } },
    note,
  ] });
});
