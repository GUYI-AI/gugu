/**
 * A link to a chat file is one file pill however it was written, built with what the host read of it.
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest';
import { createParseCaches } from '../caches';
import type { HtmlBlock } from './document';
import { parseMarkdownToBlocks } from './parse';
import type { FileLinkReadings, FileReading } from './to-html';

const LINK = 'gugu-file://5bdd8f49-629e-46b3-be22-09863096e822';

const htmlBlocks = (text: string, files?: FileLinkReadings) =>
  parseMarkdownToBlocks('t', text, undefined, undefined, 0, undefined, files).filter((block): block is HtmlBlock => block.kind === 'html');

function pills(text: string, files?: FileLinkReadings): HTMLElement[] {
  const root = document.createElement('div');
  root.innerHTML = htmlBlocks(text, files).map((block) => block.html).join('');
  return [...root.querySelectorAll<HTMLElement>('.gg-md-mention')];
}

const reading = (read: FileReading): FileLinkReadings => ({ readings: new Map([[LINK, read]]), unreadable: 'File unavailable' });

describe('file pills', () => {
  it('draws a named link, a bare link and an @ mention of the same file as one kind of pill, and names its links once', () => {
    const text = `[a-note.md](${LINK}) ${LINK} @[a-note.md](${LINK})`;
    expect(pills(text).map((pill) => [pill.dataset.mentionKind, pill.dataset.mentionId, pill.textContent])).toEqual([
      ['file', LINK, 'a-note.md'], ['file', LINK, ''], ['file', LINK, 'a-note.md'],
    ]);
    expect(htmlBlocks(text).map((block) => block.fileLinks)).toEqual([[LINK]]);
    expect(pills('[site](https://example.com)')).toEqual([]);
  });

  it('names each pill as read: the file\'s name; unreadable, greyed with why, the link\'s words or "File unavailable"', () => {
    const text = `[my words](${LINK}) and ${LINK}`;
    expect(pills(text, reading({ name: 'a-note.md', reason: null })).map((pill) => [pill.textContent, pill.dataset.unavailable]))
      .toEqual([['a-note.md', undefined], ['a-note.md', undefined]]);
    expect(pills(text, reading({ name: null, reason: 'Unavailable' })).map((pill) => [pill.textContent, pill.dataset.unavailable, pill.title]))
      .toEqual([['my words', 'true', 'Unavailable'], ['File unavailable', 'true', 'Unavailable']]);
  });

  it('builds a text again when what the host read of its files changes, and only then', () => {
    let files = reading({ name: 'a-note.md', reason: null });
    const caches = createParseCaches(undefined, undefined, undefined, () => files);
    const first = caches.parseBlocks('m', `see ${LINK}`);
    expect(caches.parseBlocks('m', `see ${LINK}`)).toBe(first);
    files = reading({ name: null, reason: 'Unavailable' });
    expect(caches.parseBlocks('m', `see ${LINK}`)).not.toBe(first);
  });
});
