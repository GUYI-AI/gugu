import { expect, it } from 'vitest';
import { fileTabLabels } from './file-tab-label';

function hints(...paths: string[]) {
  return fileTabLabels(paths.map((path) => ({ path, title: null }))).map((tab) => tab.hint);
}

it('keeps the root when absolute and relative tabs share all their path segments', () => {
  expect(hints('src/a.ts', '/src/a.ts')).toEqual(['src', '/src']);
  expect(hints('a.ts', '/a.ts')).toEqual([undefined, '/']);
});

it('keeps short unique hints and does not invent hints for identical paths', () => {
  expect(hints('/a/x/t', '/b/x/t', '/c/y/t')).toEqual(['a/x', 'b/x', 'y']);
  expect(hints('/a/t', '/a/t')).toEqual([undefined, undefined]);
});
