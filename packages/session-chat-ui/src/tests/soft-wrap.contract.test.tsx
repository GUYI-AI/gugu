import { describe, expect, it } from 'vitest';
import { applySoftWraps, measureSoftWrap } from '../core/measure/soft-wrap';

const FONT = '12px monospace';
const widthOf = (text: string) => {
  const context = document.createElement('canvas').getContext('2d')!;
  context.font = FONT;
  return context.measureText(text).width;
};

describe('soft wrap', () => {
  it.each(['='.repeat(80), '~~~^^^'.repeat(12), `aaa\n${'='.repeat(60)}\nbbb`, `a\r\n${'='.repeat(50)}\r\nz`])(
    'breaks a run of symbols wider than the box so that none of it is cut off: %j', text => {
      const wrapped = measureSoftWrap(text, 160, FONT);
      const lines = applySoftWraps(text, wrapped.softWrapOffsets).split(/\r?\n/);
      expect(lines).toHaveLength(wrapped.visualLineCount);
      for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(160.5);
      expect(lines.join('')).toBe(text.replace(/\r?\n/g, ''));
    });

  it.each([`abcdefghij${' '.repeat(100)}`, ' '.repeat(80)])('adds no line for white space hanging past the end: %j', text => {
    expect(measureSoftWrap(text, 160, FONT)).toEqual({ visualLineCount: 1, softWrapOffsets: [] });
  });
});
