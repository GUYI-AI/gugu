import { describe, expect, it, vi } from 'vitest';
import { readMessageQuote } from '@gugu/core/shared/ui/messageQuote';
import { addSessionSelection, consumeSessionQuote, getSessionQuote, quotedSessionPrompt, restoreSessionQuote, sessionQuotes, setSessionQuote, linkedFileAttachment, selectedDraft } from './session-quote-draft';

const first = { source: { kind: 'session' as const, sessionId: 'task', itemId: 'first' }, text: 'same words', sender: 'Agent' };
describe('task quote admission', () => {
  it('serializes only the captured quote and does not clear a newer quote chosen during upload', () => {
    const store = {}, otherSession = {}, changed = vi.fn();
    const unsubscribe = sessionQuotes.subscribe(changed);
    setSessionQuote(store, first);
    const captured = getSessionQuote(store);
    const second = { ...first, source: { ...first.source, itemId: 'second' } };
    setSessionQuote(store, second);
    expect(readMessageQuote(quotedSessionPrompt('question', captured))).toMatchObject({ source: first.source, body: 'question' });
    consumeSessionQuote(store, captured);
    expect(getSessionQuote(store)).toBe(second);
    expect(getSessionQuote(otherSession)).toBeNull();
    consumeSessionQuote(store, second);
    expect(getSessionQuote(store)).toBeNull();
    expect(changed).toHaveBeenCalledTimes(3);
    unsubscribe();
    setSessionQuote(store, first);
    expect(changed).toHaveBeenCalledTimes(3);
  });
  it('restores an unsent prompt into the card and leaves plain blockquotes alone', () => {
    const store = {};
    expect(restoreSessionQuote(store, quotedSessionPrompt('question', first))).toBe('question');
    expect(getSessionQuote(store)).toEqual(first);
    // Words typed while a quote waits keep it: a plain blockquote is the person's own text, not a quote to decode.
    expect(restoreSessionQuote(store, '> plain words\n\nquestion')).toBe('> plain words\n\nquestion');
    expect(getSessionQuote(store)).toEqual(first);
  });
  it('quotes a file as its link for the agent, and a returned prompt shows the file on its card again', () => {
    const picture = linkedFileAttachment({ itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', name: 'shot (1).png' });
    expect(picture).toMatchObject({ kind: 'image', fileName: 'shot (1).png', source: { kind: 'item', itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c' } });
    const prompt = quotedSessionPrompt('what is this?', { ...first, text: '', files: [picture] });
    expect(readMessageQuote(prompt)).toMatchObject({ excerpt: '[shot (1).png](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)', body: 'what is this?' });
    const store = {};
    expect(restoreSessionQuote(store, prompt)).toBe('what is this?');
    expect(getSessionQuote(store)).toMatchObject({ text: '', files: [{ kind: 'image', fileName: 'shot (1).png', source: { kind: 'item', itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c' } }] });
  });
});

it('preserves the order and sources of numbered selections, including files quoted as literal text', () => {
  const owner = {}, restored = {};
  const second = { ...first, source: { ...first.source, itemId: 'second' }, text: '[notes](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)' };
  addSessionSelection(owner, first);
  addSessionSelection(owner, second);
  const body = '> ordinary quote\n\nwhy?';
  const sent = quotedSessionPrompt(body, getSessionQuote(owner));
  expect(sent).toContain('> 1. [Agent](gugu-session://task?message=first)');
  expect(sent).toContain('> 2. [Agent](gugu-session://task?message=second)');
  const pending = getSessionQuote(owner);
  expect(restoreSessionQuote(owner, sent)).toBe(body);
  expect(getSessionQuote(owner)).toBe(pending);
  expect(restoreSessionQuote(restored, sent)).toBe(body);
  expect(getSessionQuote(restored)).toMatchObject({ selections: [first, second] });
  expect(quotedSessionPrompt(body, getSessionQuote(restored))).toBe(sent);
});

it('only consumes accepted selections and keeps the newer selection made while sending', () => {
  const owner = {};
  addSessionSelection(owner, first);
  const sent = getSessionQuote(owner);
  addSessionSelection(owner, { ...first, text: 'late' });
  consumeSessionQuote(owner, sent);
  expect(getSessionQuote(owner)).toMatchObject({ selections: [{ text: 'late' }] });
  expect(quotedSessionPrompt('why?', getSessionQuote(owner))).not.toContain('same words');
});

it('appends after screenshot numbers and stops at a nonconsecutive block in the body', () => {
  const owner = {};
  setSessionQuote(owner, selectedDraft([{ ...first, id: 'old' }], 7));
  const sent = getSessionQuote(owner);
  addSessionSelection(owner, { ...first, text: 'second' });
  const body = '> 11. [Other](gugu-session://task?message=other)\n> literal\n\nbody';
  const text = quotedSessionPrompt(body, getSessionQuote(owner));
  expect(readMessageQuote(text)).toMatchObject({ selections: [{ number: 8 }, { number: 9 }], body });
  expect(readMessageQuote(text.replace('8.', '0.'))).toBeNull();
  const restored = {};
  expect(restoreSessionQuote(restored, text)).toBe(body);
  expect(quotedSessionPrompt(body, getSessionQuote(restored))).toBe(text);
  consumeSessionQuote(owner, sent);
  expect(getSessionQuote(owner)).toMatchObject({ selections: [{ text: 'second' }] });
  setSessionQuote(owner, null);
  setSessionQuote(restored, null);
});
