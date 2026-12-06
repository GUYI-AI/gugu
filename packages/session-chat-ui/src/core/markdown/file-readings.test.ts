/**
 * A link to a chat file is one file pill however it was written, laid out with what the host read of it.
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest';
import type { HtmlBlock } from './document';
import { fileLinkHrefs, fileReadingsKey, withFileReadings, type FileReading } from './file-readings';
import { parseMarkdownToBlocks } from './parse';

const LINK = 'gugu-file://5bdd8f49-629e-46b3-be22-09863096e822';

function html(text: string): string {
  return parseMarkdownToBlocks('t', text).filter((block): block is HtmlBlock => block.kind === 'html').map((block) => block.html).join('');
}

function pills(markup: string): HTMLElement[] {
  const root = document.createElement('div');
  root.innerHTML = markup;
  return [...root.querySelectorAll<HTMLElement>('.gg-md-mention')];
}

describe('file pills', () => {
  it('draws a named link, a bare link and an @ mention of the same file as one kind of pill', () => {
    const markup = html(`[a-note.md](${LINK}) ${LINK} @[a-note.md](${LINK})`);
    expect(pills(markup).map((pill) => [pill.dataset.mentionKind, pill.dataset.mentionId, pill.textContent])).toEqual([
      ['file', LINK, 'a-note.md'], ['file', LINK, ''], ['file', LINK, 'a-note.md'],
    ]);
    const root = document.createElement('div');
    root.innerHTML = markup;
    expect(fileLinkHrefs(root)).toEqual([LINK]);
  });

  it('leaves a web link a link', () => {
    expect(pills(html('[site](https://example.com)'))).toEqual([]);
  });

  it('names each pill as read: the file\'s name, the link\'s words, or the reading\'s words for a bare link', () => {
    const markup = html(`[my words](${LINK}) and ${LINK}`);
    const named: FileReading = { name: 'a-note.md', unavailable: false, title: 'a-note.md', fallback: 'File unavailable' };
    expect(pills(withFileReadings(markup, () => named)).map((pill) => pill.textContent)).toEqual(['a-note.md', 'a-note.md']);
    const gone: FileReading = { name: null, unavailable: true, title: 'Unavailable', fallback: 'File unavailable' };
    const read = pills(withFileReadings(markup, () => gone));
    expect(read.map((pill) => [pill.textContent, pill.dataset.unavailable, pill.title])).toEqual([
      ['my words', 'true', 'Unavailable'], ['File unavailable', 'true', 'Unavailable'],
    ]);
  });

  it('keys a block\'s layout by its readings, so a reading arriving measures it again', () => {
    const markup = html(`see ${LINK}`);
    expect(fileReadingsKey(markup, () => undefined)).not.toBe(
      fileReadingsKey(markup, () => ({ name: 'a-note.md', unavailable: false, title: '', fallback: '' })));
    expect(fileReadingsKey(html('no files'), () => undefined)).toBe('');
  });
});
