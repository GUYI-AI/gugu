import { describe, expect, it } from 'vitest';
import { decodeV2SessionUpdate } from './decode';
import { codexQuestionItem } from './codex-question-item';

// The item `request_user_input_async` completes with (codex 0.180.0).
const item = {
  type: 'agentMessage', id: 'call_1', text: '午饭吃什么？\n1. 面\n2. 饭', phase: 'final_answer', delivery: 'async',
  questions: [{ title: '午饭吃什么？', options: ['面', '饭', '面'] }, { title: '还有别的要求吗？' }],
};

describe('codexQuestionItem', () => {
  it('reads an ask from the questions a completed item carries, and the bridge notification carries it to the host', () => {
    const ask = codexQuestionItem(item)!;
    expect(ask).toEqual({
      key: 'call_1',
      questions: [{ question: '午饭吃什么？', options: [{ label: '面' }, { label: '饭' }] }, { question: '还有别的要求吗？', options: [] }],
      reply: { tag: 'send_user_message_question_reply', questionIds: ['["request_user_input_async","call_1",0]', '["request_user_input_async","call_1",1]'] },
    });
    expect(decodeV2SessionUpdate({ sessionUpdate: '_gugu_ask', ask })).toEqual({ kind: 'harness_ask', ask });
  });

  it('is no ask without questions, whatever the item is called or says about delivery', () => {
    expect(codexQuestionItem({ type: 'agentMessage', id: 'call_2', text: 'done', delivery: 'async' })).toBeNull();
    expect(codexQuestionItem({ ...item, questions: [] })).toBeNull();
    expect(codexQuestionItem({ ...item, questions: [{ options: ['面'] }] })).toBeNull();
    expect(codexQuestionItem(undefined)).toBeNull();
  });
});
