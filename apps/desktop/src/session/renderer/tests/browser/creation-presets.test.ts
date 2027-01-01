import { expect, it } from 'vitest';
import { drawChineseName, drawEnglishName, nameDeck } from '@renderer/features/sessions/creation-presets';

it('draws distinct suggestions, including across a reshuffle boundary', () => {
  expect(new Set(Array.from({ length: 500 }, drawChineseName)).size).toBe(500);
  expect(new Set(Array.from({ length: 100 }, drawEnglishName)).size).toBe(100);
  const draw = nameDeck(['星野', '月白', '月白', '清和']);
  const names = Array.from({ length: 30 }, draw);
  expect(names.every((name, i) => !i || name !== names[i - 1])).toBe(true);
});
