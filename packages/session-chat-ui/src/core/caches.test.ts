// @vitest-environment jsdom
import { createParseCaches } from '@session-chat/core/caches';
import { expect, it } from 'vitest';

it('keeps the parsed blocks of the messages read most recently, a bounded number of them', () => {
  const caches = createParseCaches();
  const onScreen = caches.parseBlocks('m0', 'a message on screen');
  const scrolledPast = caches.parseBlocks('m1', 'a message scrolled past');
  for (let i = 2; i < 2000; i += 1) {
    caches.parseBlocks(`m${i}`, `message ${i}`);
    // A message on screen is read on every render: it stays, with the same blocks.
    if (i % 100 === 0) expect(caches.parseBlocks('m0', 'a message on screen')).toBe(onScreen);
  }
  expect(caches.parseBlocks('m0', 'a message on screen')).toBe(onScreen);
  // One read long ago is parsed again when it comes back: equal blocks, not the ones kept before.
  const again = caches.parseBlocks('m1', 'a message scrolled past');
  expect(again).not.toBe(scrolledPast);
  expect(again).toEqual(scrolledPast);
});
