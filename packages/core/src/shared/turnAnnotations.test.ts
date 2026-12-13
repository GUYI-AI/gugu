import { describe, expect, it } from 'vitest';
import { MESSAGE_ANNOTATIONS_MAX_BYTES, annotationFitsMessage, annotationsStoredBytes, messageAnnotationBatches, type TurnAnnotation } from './turnAnnotations';

const comment = (number: number, words = 'Make it red', quoted = 'Hero'): TurnAnnotation => ({
  number, target: 'docs/index.html', comment: words,
  promptText: `## User Comment ${number}\nHTML preview\nTarget: ${JSON.stringify(quoted)}\nComment:\n${words}`,
  source: { kind: 'web', excerpt: quoted.slice(0, 360) },
});
// What PostgreSQL writes for the column (jsonb::text): a space after every colon and comma outside strings.
const jsonbText = (value: unknown) => JSON.stringify(value).replace(/("(?:[^"\\]|\\.)*")|([:,])/g, (_, string, separator) => string ?? `${separator} `);

describe('messageAnnotationBatches', () => {
  it('counts bytes as the database does', () => {
    const rows = [comment(1, '界'.repeat(10)), comment(2, 'say "hi",\n: ok')];
    expect(annotationsStoredBytes(rows)).toBe(new TextEncoder().encode(jsonbText(rows)).length);
  });

  it('keeps a review that fits in one message, however many comments it has', () => {
    const rows = Array.from({ length: 26 }, (_, i) => comment(i + 1));
    expect(messageAnnotationBatches(rows)).toEqual([rows]);
  });

  it('splits a larger review in order, every batch within the limit, nothing dropped or changed', () => {
    const rows = Array.from({ length: 40 }, (_, i) => comment(i + 1, `${i + 1} ` + '评'.repeat(800), '界'.repeat(300)));
    expect(annotationsStoredBytes(rows)).toBeGreaterThan(MESSAGE_ANNOTATIONS_MAX_BYTES);
    const batches = messageAnnotationBatches(rows);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat()).toEqual(rows);
    for (const batch of batches) expect(new TextEncoder().encode(jsonbText(batch)).length).toBeLessThanOrEqual(MESSAGE_ANNOTATIONS_MAX_BYTES);
    // Packed: no batch but the last could have taken the next comment.
    for (const [i, batch] of batches.slice(0, -1).entries()) {
      expect(annotationsStoredBytes([...batch, batches[i + 1]![0]!])).toBeGreaterThan(MESSAGE_ANNOTATIONS_MAX_BYTES);
    }
  });

  it('fills a batch to exactly the limit', () => {
    const base = comment(1, '');
    const pad = MESSAGE_ANNOTATIONS_MAX_BYTES - annotationsStoredBytes([base]);
    const exact = { ...base, promptText: base.promptText + 'x'.repeat(pad) };
    expect(annotationsStoredBytes([exact])).toBe(MESSAGE_ANNOTATIONS_MAX_BYTES);
    expect(messageAnnotationBatches([exact, comment(2)])).toEqual([[exact], [comment(2)]]);
  });

  it('refuses a comment too large for a message on its own instead of changing it', () => {
    const huge = comment(1, 'shorten this section', '页'.repeat(40_000));
    expect(annotationFitsMessage(huge)).toBe(false);
    expect(() => messageAnnotationBatches([comment(2), huge])).toThrow(/comment 1 is larger than a message can hold/);
  });
});
