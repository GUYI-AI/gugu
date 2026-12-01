import { describe, expect, it, vi } from 'vitest';
import { readMessageQuote } from '@gugu/core/shared/ui/messageQuote';
import { consumeSessionQuote, getSessionQuote, quotedSessionPrompt, restoreSessionQuote, setSessionQuote, subscribeSessionQuote, turnFileAttachment } from './session-quote-draft';

const first = { source: { kind: 'session' as const, sessionId: 'task', itemId: 'first' }, text: 'same words', sender: 'Agent' };
describe('task quote admission', () => {
  it('serializes only the captured quote and does not clear a newer quote chosen during upload', () => {
    const store = {}, otherTask = {}, changed = vi.fn();
    const unsubscribe = subscribeSessionQuote(store, changed);
    setSessionQuote(store, first);
    const captured = getSessionQuote(store);
    const second = { ...first, source: { ...first.source, itemId: 'second' } };
    setSessionQuote(store, second);
    expect(readMessageQuote(quotedSessionPrompt('question', captured))).toMatchObject({ source: first.source, body: 'question' });
    consumeSessionQuote(store, captured);
    expect(getSessionQuote(store)).toBe(second);
    expect(getSessionQuote(otherTask)).toBeNull();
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
    const picture = turnFileAttachment({ itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', version: 2, name: 'shot (1).png', mimeType: 'image/png', sizeBytes: 10 });
    expect(picture).toMatchObject({ kind: 'image', fileName: 'shot (1).png', source: { kind: 'item', itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', version: 2 } });
    const prompt = quotedSessionPrompt('what is this?', { ...first, text: '', files: [picture] });
    expect(readMessageQuote(prompt)).toMatchObject({ excerpt: '[shot (1).png](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c?v=2)', body: 'what is this?' });
    const store = {};
    expect(restoreSessionQuote(store, prompt)).toBe('what is this?');
    expect(getSessionQuote(store)).toMatchObject({ text: '', files: [{ kind: 'image', fileName: 'shot (1).png', source: { kind: 'item', itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', version: 2 } }] });
  });
});
