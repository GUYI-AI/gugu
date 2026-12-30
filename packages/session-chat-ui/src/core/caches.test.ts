// @vitest-environment jsdom
import { PARSE_CACHE_CHARS, createParseCaches, type ParseBudget } from '@session-chat/core/caches';
import { blocksPlainText } from './markdown/plain-text';
import { expect, it, vi } from 'vitest';

/** Every parse of a markdown text, counted. */
const parses = vi.hoisted(() => ({ n: 0 }));
vi.mock('./markdown/parse', async (original) => {
  const parse = await original<typeof import('./markdown/parse')>();
  return { ...parse, parseMarkdownToBlocks: (...args: Parameters<typeof parse.parseMarkdownToBlocks>) => (parses.n++, parse.parseMarkdownToBlocks(...args)) };
});

// An agent conversation's row ids carry the conversation and the turn they come from: every row shares their prefix.
const row = (i: number) => `c1:source:t${i}:message:m${i}`;
/** A reply of a third of the cap and a bit: three of them do not fit. */
const third = (i: number) => `Reply ${i}. ${'word '.repeat(Math.ceil(PARSE_CACHE_CHARS / 15))}`;
const sameAsKept = (caches: ReturnType<typeof createParseCaches>, id: string, text: string, kept: unknown) => caches.parseBlocks(id, text) === kept;
/** A conversation's caches on a budget of the test's own (the app's is shared by every conversation). */
const conversation = (budget: ParseBudget = { kept: new Set(), chars: 0, reads: new Set() }) => createParseCaches(undefined, undefined, undefined, budget);

it('keeps the rows scrolled back and forth: they come back without parsing again', () => {
  const caches = conversation();
  const blocks = Array.from({ length: 10 }, (_, i) => caches.parseBlocks(row(i), `message ${i}`));
  const plan = caches.parseBlocks(`${row(0)}:plan`, 'its plan');
  const part = caches.parseBlocks(`${row(9)}:batch-1`, 'one message of a batch');
  caches.seeRows(new Set([row(0), row(1)]));
  caches.seeRows(new Set([row(8), row(9)]));
  caches.seeRows(new Set([row(0), row(1)]));
  blocks.forEach((kept, i) => expect(sameAsKept(caches, row(i), `message ${i}`, kept)).toBe(true));
  expect(sameAsKept(caches, `${row(0)}:plan`, 'its plan', plan)).toBe(true);
  expect(sameAsKept(caches, `${row(9)}:batch-1`, 'one message of a batch', part)).toBe(true);
});

it('past the cap drops the rows off screen the longest, never the ones on screen', () => {
  const caches = conversation();
  const first = caches.parseBlocks(row(0), third(0));
  const second = caches.parseBlocks(row(1), third(1));
  // The first row is on screen: it is the most recent, the second the oldest.
  const plan = caches.parseBlocks(`${row(0)}:plan`, 'its plan');
  caches.seeRows(new Set([row(0)]));
  const latest = caches.parseBlocks(row(2), third(2));
  expect(sameAsKept(caches, row(0), third(0), first)).toBe(true);
  expect(sameAsKept(caches, `${row(0)}:plan`, 'its plan', plan)).toBe(true);
  expect(sameAsKept(caches, row(2), third(2), latest)).toBe(true);
  // The second was dropped: it parses again, to equal blocks.
  const again = caches.parseBlocks(row(1), third(1));
  expect(again).not.toBe(second);
  expect(again).toEqual(second);
});

it('keeps every row on screen even when they hold more than the cap together', () => {
  const caches = conversation();
  caches.seeRows(new Set([0, 1, 2, 3].map(row)));
  const kept = [0, 1, 2, 3].map(i => caches.parseBlocks(row(i), third(i)));
  kept.forEach((blocks, i) => expect(sameAsKept(caches, row(i), third(i), blocks)).toBe(true));
  // Off screen, they go back under the cap: the oldest of them is dropped first.
  caches.seeRows(new Set([row(3)]));
  caches.parseBlocks(row(4), 'a short one');
  expect(sameAsKept(caches, row(0), third(0), kept[0])).toBe(false);
  expect(sameAsKept(caches, row(3), third(3), kept[3])).toBe(true);
});

it('keeps one queue for every conversation: the cap holds for all of them together', () => {
  const budget: ParseBudget = { kept: new Set(), chars: 0, reads: new Set() };
  const left = conversation(budget), shown = conversation(budget);
  const old = left.parseBlocks(row(0), third(0));
  left.seeRows(new Set());
  const kept = [1, 2].map(i => shown.parseBlocks(row(i), third(i)));
  shown.seeRows(new Set([row(1), row(2)]));
  // The conversation left behind gave its row up; the one on screen keeps both.
  expect(sameAsKept(left, row(0), third(0), old)).toBe(false);
  kept.forEach((blocks, i) => expect(sameAsKept(shown, row(i + 1), third(i + 1), blocks)).toBe(true));
  expect(budget.chars).toBeLessThanOrEqual(PARSE_CACHE_CHARS + third(0).length);
});

it('counts a part on a part as its row', () => {
  const caches = conversation();
  caches.seeRows(new Set([row(0)]));
  const nested = caches.parseBlocks(`${row(0)}:batch-1:plan`, third(0));
  [1, 2].forEach(i => caches.parseBlocks(row(i), third(i)));
  expect(sameAsKept(caches, `${row(0)}:batch-1:plan`, third(0), nested)).toBe(true);
});

/** One find over the given rows of a conversation: their reader text, read the way find reads it. */
const find = (caches: ReturnType<typeof createParseCaches>, rows: readonly (readonly [number, string])[]) => {
  const reader = caches.readerTexts();
  const texts = rows.map(([i, markdown]) => reader.text(row(i), markdown));
  reader.done();
  return texts;
};

it('keeps the reader text find reads in the budget: read again without parsing, until it is the oldest past the cap', () => {
  const caches = conversation();
  const far = [0, 'A **far** reply.'] as const;
  const from = parses.n;
  expect(find(caches, [far])).toEqual(['A far reply.']);
  find(caches, [far]);
  expect(parses.n - from).toBe(1);
  // Past the cap the oldest reader text goes, like a row off screen.
  find(caches, [1, 2, 3].map(i => [i, third(i)] as const));
  find(caches, [far]);
  expect(parses.n - from).toBe(5);
  caches.clearAll();
  find(caches, [far]);
  expect(parses.n - from).toBe(6);
});

it('does not let one find push out what it read: past the cap, the next query parses only what did not fit', () => {
  const budget: ParseBudget = { kept: new Set(), chars: 0, reads: new Set() };
  const caches = conversation(budget);
  // Five replies of a third of the cap: the conversation holds more than the budget.
  const rows = [0, 1, 2, 3, 4].map(i => [i, third(i)] as const);
  const reader = caches.readerTexts();
  const from = parses.n;
  rows.forEach(([i, markdown]) => reader.text(row(i), markdown));
  // Nothing it read went while it read: the budget holds more than the cap until the find ends.
  expect(budget.chars).toBeGreaterThan(PARSE_CACHE_CHARS);
  reader.done();
  expect(budget.chars).toBeLessThanOrEqual(PARSE_CACHE_CHARS);
  expect(parses.n - from).toBe(5);
  // The next query parses the three that did not fit, not all five; so does every query after it.
  find(caches, rows);
  expect(parses.n - from).toBe(8);
  find(caches, rows);
  expect(parses.n - from).toBe(11);
});

it('reads a row without keeping it', () => {
  const caches = conversation();
  const read = caches.readBlocks('m0', 'a row read by find');
  expect(caches.readBlocks('m0', 'a row read by find')).not.toBe(read);
  expect(caches.readBlocks('m0', 'a row read by find')).toEqual(read);
  // A kept row is read as it is kept.
  const kept = caches.parseBlocks('m0', 'a row read by find');
  expect(caches.readBlocks('m0', 'a row read by find')).toBe(kept);
});

it('shares the growing parse across measurement, painting and reading until the source changes', () => {
  const caches = createParseCaches();
  const source = 'Before\n\nA **live** paragraph\n1\n2';
  const first = caches.parseBlocksStreaming('a', source);
  expect(caches.parseBlocksStreaming('a', source)).toBe(first);
  const grown = caches.parseBlocksStreaming('a', source + '\n3');
  expect(grown.at(-1)).not.toBe(first.at(-1));
  expect(grown[0]).toBe(first[0]);
  caches.parseBlocks('a', source);
  expect(caches.parseBlocksStreaming('a', source)[0]).not.toBe(first[0]);
  expect(caches.parseBlocksStreaming('a', 'Edited')).toMatchObject([{ kind: 'html', text: 'Edited' }]);
});

it('reuses completed lines of a growing paragraph and reinterprets them when Markdown changes', () => {
  const caches = createParseCaches();
  const text = 'Summary **ready**' + '\n4'.repeat(256);
  const before = caches.parseBlocksStreaming('m', text);
  const after = caches.parseBlocksStreaming('m', text + '\n5');
  expect(after).toMatchObject(createParseCaches().parseBlocks('m', text + '\n5'));
  expect(after[0]?.kind === 'html' && after[0].paragraph?.start).toBe(before[0]);
  const heading = text + '\n5\n===';
  expect(caches.parseBlocksStreaming('m', heading)).toEqual(caches.parseBlocks('m', heading));
});

it('keeps the Markdown context of multiline constructs while short lines stream in', () => {
  for (const start of ['~~~txt', '> quote', '- list', 'A | B\n-- | --', '**open']) {
    const caches = createParseCaches();
    const source = start + '\n4'.repeat(160);
    caches.parseBlocksStreaming('m', source);
    const live = caches.parseBlocksStreaming('m', source + '\n5');
    if (start === '**open') expect(live).toMatchObject([{ html: (caches.parseBlocks('m', source + '\n5**')[0] as { html: string }).html }]);
    else expect(live).toEqual(caches.parseBlocks('m', source + '\n5'));
  }
});

it('does not turn the line above a first list item into a heading while the item has no text', () => {
  for (const next of ['\n-', '\n- ', '\n- *', '\n- **', '\n--']) {
    expect(createParseCaches().parseBlocksStreaming('m', 'Points:' + next)).toEqual(createParseCaches().parseBlocksStreaming('m', 'Points:'));
  }
});

it('keeps a list on screen while an item that opens in bold is being written', () => {
  const caches = createParseCaches();
  for (const next of ['\n- *', '\n- **', '\n- **Th', '\n- **Three*', '\n- **Three**']) {
    const text = blocksPlainText(caches.parseBlocksStreaming('m', '- one\n- two' + next));
    expect(text).toContain('one');
    expect(text).toContain('two');
    expect(text).not.toContain('*');
  }
});

it('paints the stars of code as written while its fence is still open', () => {
  for (const [written, drawn] of [
    ['```sql\nSELECT *', 'SELECT *'],
    ['```sql\nSELECT *\n``', 'SELECT *'],
    ['~~~\nls src/ **', 'ls src/ **'],
    ['- item\n\n  ```sql\n  SELECT *', 'SELECT *'],
  ]) {
    expect(blocksPlainText(createParseCaches().parseBlocksStreaming('m', written))).toContain(drawn);
  }
});

it('keeps hard breaks across split chunks, edits, paragraph boundaries and finalization', () => {
  const caches = createParseCaches();
  const prefix = 'Start' + '\r\n行'.repeat(100);
  let text = prefix;
  for (const next of ['\r\n', '4', '\r\n5', '\r\n6'.repeat(100), '\r\n7', '\n\nNew']) {
    text += next;
    expect(blocksPlainText(caches.parseBlocksStreaming('m', text))).toBe(text.trimEnd().replaceAll('\r\n', '\n'));
  }
  expect(blocksPlainText(caches.parseBlocks('m', text))).toBe(text.replaceAll('\r\n', '\n'));
});

it('drops the previous paragraph when the entire streamed text is retracted', () => {
  const caches = createParseCaches();
  const text = 'Start' + '\n4'.repeat(66);
  const prior = caches.parseBlocksStreaming('reply', text);
  expect(caches.parseBlocksStreaming('reply', '')).toEqual([]);
  const restored = caches.parseBlocksStreaming('reply', text);
  expect(restored === prior).toBe(false);
  expect(restored).toEqual(caches.parseBlocks('reply', text));
});

it('keeps a hard break inside the same paragraph when the next chunk starts on a new line', () => {
  const caches = createParseCaches();
  const prefix = 'a' + '\nb'.repeat(62) + '\n';
  caches.parseBlocksStreaming('m', prefix);
  const text = prefix + 'c';
  expect(caches.parseBlocksStreaming('m', text)).toEqual(caches.parseBlocks('m', text));
});

it('keeps disclosure keys stable when the live reply is split at different paragraph boundaries', () => {
  const caches = conversation();
  const first = '<details><summary>One</summary>\n\n~~~html\n</details>\n~~~\n\n</details>\n\n';
  const second = '<details><summary>Two</summary>Body</details>';
  const start = 'Intro\n\n';
  const all = start + first + second;
  caches.parseBlocksStreaming('a', start);
  caches.parseBlocksStreaming('a', start + first.split('~~~')[0]);
  const partial = caches.parseBlocksStreaming('a', start + first);
  const live = caches.parseBlocksStreaming('a', all);
  expect(live[1]).toBe(partial[1]);
  const keys = (blocks: typeof live) => blocks.flatMap(block => block.kind === 'html' ? block.disclosures ?? [] : []);
  expect(new Set(keys(live)).size).toBe(2);
  expect(keys(live)).toEqual(keys(caches.parseBlocks('a', all)));
});
