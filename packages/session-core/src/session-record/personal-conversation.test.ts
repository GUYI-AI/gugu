import { buildSystemNoticeEnvelope, renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { expect, it } from 'vitest';
import type { TranscriptMessage, TranscriptTurn } from '../acp/client';
import { CODEX_QUESTION_REPLY_TAG } from './question-answer';
import { isOwnerTypedInput, personalConversationMessages, personalConversationPreview } from './personal-conversation';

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

it('keeps a completed App delivery out of the sidebar without hiding a pasted example or the reply', () => {
  const typed = (id: string, text: string) => user(id, text, { guguOrigin: 'manual' });
  const preview = (...items: TranscriptMessage[]) => personalConversationPreview(turn({ kind: 'owner' }, items))?.text;
  const example = '<gugu_human_tool_result>\n' + JSON.stringify({
    tool: 'app_install', request_id: 'test', state: 'finished', result: { installed: false, outcome: 'declined' },
  }) + '\n</gugu_human_tool_result>';
  const receipt = typed('receipt', example + '\nThis is the actual outcome of the original human request. Pending was not approval. Continue only the corresponding work.');
  expect(preview(receipt)).toBeUndefined();
  expect(preview(typed('manual', 'My last question'), receipt)).toBe('My last question');
  expect(preview(receipt, { ...reply('done'), at: 2 })).toBe('re done');
  expect(preview(typed('example', example))).toBe(example);
});

it('shows what was answered on a question card, not the wrapping the agent reads', () => {
  const typed = (id: string, text: string) => user(id, text, { guguOrigin: 'manual' });
  const preview = (...items: TranscriptMessage[]) => personalConversationPreview(turn({ kind: 'owner' }, items))?.text;
  // The envelope codex records hold: one line, an entry per question.
  const codex = (...answers: string[]) => typed('codex', `<${CODEX_QUESTION_REPLY_TAG}>\n${
    JSON.stringify(answers.map((answer, index) => ({ answer, questionItemId: String(index) })))}\n</${CODEX_QUESTION_REPLY_TAG}>`);
  const skipped = 'Skipped: the user gave no answer to this question.';
  const discuss = 'The user wants to discuss this question before answering it.';
  const dismissed = 'The user dismissed this question without answering it.';
  expect(preview(codex('noodles', 'noon'))).toBe('noodles / noon');
  expect(preview(typed('gugu', '<gugu_question_answer>\n{"state":"answered","answers":[{"selected":["noodles"]}]}\n</gugu_question_answer>\nThe owner submitted.')))
    .toBe('noodles');
  expect(preview(typed('before', 'My last question'), codex(dismissed, dismissed))).toBe('My last question');
  // A skip or a put-off is nobody's words, and this side has no language to say it in.
  expect(preview(codex('noodles', skipped))).toBe('noodles');
  expect(preview(typed('before', 'My last question'), codex(discuss, discuss))).toBe('My last question');
  expect(preview(typed('before', 'My last question'), codex(skipped, skipped)))
    .toBe('My last question');
});

it('keeps the line breaks of a reply, so a code fence still opens on its own line', () => {
  const said = personalConversationPreview(turn({ kind: 'owner' }, [user('u', '问', { guguOrigin: 'manual' }),
    { ...reply('r'), at: 2, text: '查询语句如下。  \n\n\n\n```sql\nSELECT   *' }]));
  expect(said?.text).toBe('查询语句如下。\n\n```sql\nSELECT *');
});

it('ends the 180-unit sidebar preview before a split pair without dropping a fitting emoji', () => {
  const preview = (text: string) => personalConversationPreview(turn({ kind: 'owner' }, [user('u', text, { guguOrigin: 'manual' })]))?.text;
  const head = '前'.repeat(179);
  expect(preview(head + '🌿后')).toBe(head);
  expect(preview(head.slice(1) + '🌿后')).toBe(head.slice(1) + '🌿');
  expect(preview(head + '中后')).toBe(head + '中');
});

it('takes what follows the outcome of a request put to the person as said to them, and not the outcome itself', () => {
  const notice = (ref?: 'ask') => user('n', buildSystemNoticeEnvelope({ messageId: '11111111-1111-4111-8111-111111111111', at: '2026-12-06 08:00 UTC', content: 'The run ended.', ...(ref ? { ref } : {}) }), { guguOrigin: 'communication' });
  const after = (ref?: 'ask') => turn({ kind: 'delivery' }, [notice(ref), reply('n')]);
  expect(personalConversationMessages(after('ask')).map(item => item.id)).toEqual(['n', 'reply-n']);
  expect(personalConversationPreview({ ...after('ask'), endedAt: 2 })?.text).toBe('re n');
  // Any other notice of Gugu's still belongs to nobody's conversation.
  expect(personalConversationMessages(after())).toEqual([]);
});
