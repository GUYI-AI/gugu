// @vitest-environment jsdom
import { createParseCaches } from '@session-chat/core/caches';
import { blocksPlainText } from './markdown/plain-text';
import { expect, it } from 'vitest';

it('keeps the parsed blocks of the rows in the window, and of what was parsed since the last trim', () => {
  const caches = createParseCaches();
  // An agent conversation's row ids carry the conversation and the turn they come from: every row shares their prefix.
  const row = (i: number) => `c1:source:t${i}:message:m${i}`;
  const onScreen = caches.parseBlocks(row(0), 'a message on screen');
  const plan = caches.parseBlocks(`${row(0)}:plan`, 'its plan');
  const part = caches.parseBlocks(row(2), 'a message drawn in parts');
  const scrolledPast = caches.parseBlocks(row(1), 'a message scrolled past');
  // A row's parts (`…:batch-1`) and a row's roles (`…:plan`) count as the row.
  const window = new Set([row(0), `${row(2)}:batch-1`]);
  caches.retainBlocks(window);
  // Parsed since the last trim: still kept once.
  expect(caches.readBlocks(row(1), 'a message scrolled past')).toBe(scrolledPast);
  caches.retainBlocks(window);
  expect(caches.parseBlocks(row(0), 'a message on screen')).toBe(onScreen);
  expect(caches.parseBlocks(`${row(0)}:plan`, 'its plan')).toBe(plan);
  expect(caches.parseBlocks(row(2), 'a message drawn in parts')).toBe(part);
  // Off the window it is parsed again when it comes back: equal blocks, not the ones kept before.
  const again = caches.parseBlocks(row(1), 'a message scrolled past');
  expect(again).not.toBe(scrolledPast);
  expect(again).toEqual(scrolledPast);
});

it('reads a row without keeping it', () => {
  const caches = createParseCaches();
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
    if (start === '**open') expect(live).toEqual([]);
    else expect(live).toEqual(caches.parseBlocks('m', source + '\n5'));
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
