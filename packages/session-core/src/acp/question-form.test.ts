import type { CreateElicitationRequest } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { questionAnswerError } from '../../../core/src/shared/questionAnswer.ts';
import { readQuestionForm } from './question-form';

const form = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  mode: 'form', sessionId: 's', toolCallId: 'call-1', message: 'Which database?',
  requestedSchema: { type: 'object', properties }, ...extra,
}) as CreateElicitationRequest;
const pick = { type: 'string', title: 'Database', oneOf: [{ const: 'pg', title: 'Postgres', description: 'Server' }, { const: 'lite', title: 'SQLite' }] };
const other = { type: 'string', title: 'Other' };

describe('readQuestionForm', () => {
  it('reads one choice and its Other box', () => {
    const read = readQuestionForm(form({ q: pick, q_custom: other }))!;
    expect(read.toolCallId).toBe('call-1');
    expect(read.questions).toEqual([{ question: 'Which database?', header: 'Database', multiSelect: false,
      options: [{ optionId: 'pg', name: 'Postgres', description: 'Server' }, { optionId: 'lite', name: 'SQLite' }] }]);
    expect(read.content([{ selected: ['pg'] }])).toEqual({ q: 'pg' });
    expect(read.content([{ selected: [], other: ' DuckDB ' }])).toEqual({ q_custom: 'DuckDB' });
    expect(read.content([{ selected: ['pg'], other: 'version 17' }])).toEqual({ q: 'pg', q_custom: 'version 17' });
    expect(read.content([{ selected: [], skipped: true }])).toEqual({});
  });

  it('reads several questions, multiple choice included', () => {
    const read = readQuestionForm(form({
      a: { ...pick, description: 'Where is it stored?' },
      b: { type: 'array', description: 'What else?', items: { type: 'string', enum: ['cache', 'queue'] } },
    }, { message: 'Please answer.' }))!;
    expect(read.questions.map((question) => [question.question, question.header, question.multiSelect]))
      .toEqual([['Where is it stored?', 'Database', false], ['What else?', undefined, true]]);
    expect(read.content([{ selected: ['lite'] }, { selected: ['cache', 'queue'] }]))
      .toEqual({ a: 'lite', b: ['cache', 'queue'] });
  });

  it('takes a written answer only for the field that has an Other box', () => {
    const read = readQuestionForm(form({ a: pick, a_custom: other, b: pick }))!;
    expect(read.questions.map((question) => question.choicesOnly)).toEqual([undefined, true]);
    expect(questionAnswerError(read.questions, [{ selected: [], other: 'DuckDB' }, { selected: ['pg'] }])).toBeNull();
    expect(questionAnswerError(read.questions, [{ selected: ['pg'] }, { selected: [], other: 'DuckDB' }])).not.toBeNull();
    expect(read.content([{ selected: [], other: 'DuckDB' }, { selected: ['lite'] }])).toEqual({ a_custom: 'DuckDB', b: 'lite' });
  });

  it.each([
    ['no tool call (a relayed MCP form)', form({ q: pick }, { toolCallId: undefined })],
    ['a secret beside a choice', form({ q: pick, apiKey: { type: 'string' } })],
    ['only free text', form({ token: { type: 'string', title: 'Token' } })],
    ['an Other box of no question', form({ q: pick, token_other: other })],
    ['a boolean', form({ ok: { type: 'boolean' } })],
    ['a URL', { mode: 'url', sessionId: 's', toolCallId: 'c', message: 'Sign in', url: 'https://example.com', elicitationId: 'e' } as CreateElicitationRequest],
    ['nothing to ask', form({})],
    ['two options with one value', form({ q: { type: 'string', enum: ['a', 'a'] } })],
  ])('refuses %s', (_name, request) => {
    expect(readQuestionForm(request)).toBeNull();
  });
});
