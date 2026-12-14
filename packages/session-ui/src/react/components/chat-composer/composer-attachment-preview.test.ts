import { expect, it } from 'vitest';
import { isTextPreviewableFile } from './composer-attachment-preview';

it('uses the declared media type without parameters before falling back to the filename', () => {
  expect(isTextPreviewableFile({ name: 'data', type: 'application/json; charset=utf-8' })).toBe(true);
  expect(isTextPreviewableFile({ name: 'x.log', type: 'application/octet-stream; foo=bar' })).toBe(true);
  expect(isTextPreviewableFile({ name: 'x.txt', type: 'image/png; foo=bar' })).toBe(false);
  expect(isTextPreviewableFile({ name: 'x.txt', type: '; foo=bar' })).toBe(false);
});
