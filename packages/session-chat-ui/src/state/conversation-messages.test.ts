import { expect, it } from 'vitest';
import { conversationLink } from '@gugu/core/shared/ui/guguLink';
import type { ChatMessage, TranscriptTurn } from '@session-chat/model';
import { conversationMessages } from './conversation-messages';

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
