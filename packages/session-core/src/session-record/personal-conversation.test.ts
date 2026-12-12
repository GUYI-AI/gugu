import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { expect, it } from 'vitest';
import type { TranscriptMessage, TranscriptTurn } from '../acp/client';
import { isOwnerTypedInput, personalConversationMessages } from './personal-conversation';

const chat = (chatKind: 'dm' | 'group') => renderDeliveryEnvelope({ route: 'chat', chat: `${chatKind}-1`, chatKind, from: 'Someone',
  fromId: 'user:someone', fromType: 'human', messageId: `msg:${chatKind}`, at: '2026-12-06 08:00 UTC', content: 'hello' });
const user = (id: string, text: string, _meta: Record<string, unknown>): TranscriptMessage =>
  ({ kind: 'message', id, seq: 0, role: 'user', text, _meta });
const reply = (id: string): TranscriptMessage => ({ kind: 'message', id: `reply-${id}`, seq: 0, role: 'assistant', text: `re ${id}` });
const turn = (trigger: TranscriptTurn['trigger'], items: TranscriptMessage[]): TranscriptTurn =>
  ({ id: 't', seq: 0, initiator: 'user', trigger, startedAt: 1, items });

it('is the owner\'s typing only when the message was queued as manual and carries no envelope', () => {
  expect(isOwnerTypedInput(user('a', 'typed here', { guguOrigin: 'manual' }))).toBe(true);
  expect(isOwnerTypedInput(user('b', chat('dm'), { guguOrigin: 'manual' }))).toBe(false);
  expect(isOwnerTypedInput(user('c', chat('group'), { guguOrigin: 'communication' }))).toBe(false);
  expect(isOwnerTypedInput(user('d', 'opening brief', { guguOrigin: 'typed' }))).toBe(false);
  expect(isOwnerTypedInput(user('e', 'no record', {}))).toBe(false);
});

it('decides each segment by its own message, whoever opened the turn', () => {
  const selected = personalConversationMessages(turn({ kind: 'owner' }, [
    user('group', chat('group'), { guguOrigin: 'communication' }), reply('group'),
    user('typed', 'now this', { guguOrigin: 'manual' }), reply('typed'),
  ]));
  expect(selected.map(item => item.text)).toEqual(['now this', 're typed']);
});

it('still reads records written before guguOrigin by their stored owner flag and their turn', () => {
  const selected = personalConversationMessages(turn({ kind: 'delivery' }, [
    user('delivery', chat('group'), {}), reply('first'),
    user('steer', 'owner steers', { guguOwnerInput: true }), reply('second'),
  ]));
  expect(selected.map(item => item.text)).toEqual(['owner steers', 're second']);
});
