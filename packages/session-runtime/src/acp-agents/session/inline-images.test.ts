import { describe, expect, it } from 'vitest';
import { inlinePromptParts } from './inline-images';

const ids: Record<string, number> = { 'aaa': 0, 'bbb': 1 };
const imageOf = (itemId: string) => ids[itemId] ?? null;

describe('inlinePromptParts', () => {
  it('puts each picture right after its link, keeping the link in the words', () => {
    expect(inlinePromptParts('look ![Image 1](gugu-file://aaa) and ![Image 2](gugu-file://bbb) ok', imageOf)).toEqual([
      { text: 'look ![Image 1](gugu-file://aaa)' }, { image: 0 }, { text: ' and ![Image 2](gugu-file://bbb)' }, { image: 1 }, { text: ' ok' },
    ]);
  });

  it('keeps the usual layout when no link is a picture sent as an image', () => {
    expect(inlinePromptParts('plain words', imageOf)).toBeNull();
    expect(inlinePromptParts('![x](gugu-file://zzz)', imageOf)).toBeNull();
  });

  it('leaves a link whose picture is not sent as written', () => {
    expect(inlinePromptParts('![a](gugu-file://zzz) ![b](gugu-file://aaa)', imageOf)).toEqual([
      { text: '![a](gugu-file://zzz) ![b](gugu-file://aaa)' }, { image: 0 },
    ]);
  });
});
