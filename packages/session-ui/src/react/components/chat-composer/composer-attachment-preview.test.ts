import { expect, it } from 'vitest';
import { pastedTextFile } from './composer-attachment-file';
import {
  ATTACHMENT_PREVIEW_TEXT_MAX_BYTES as limit,
  isTextPreviewableFile,
  readAttachmentPreviewText,
} from './composer-attachment-preview';

it('uses the declared media type without parameters before falling back to the filename', () => {
  expect(isTextPreviewableFile({ name: 'data', type: 'application/json; charset=utf-8' })).toBe(true);
  expect(isTextPreviewableFile({ name: 'x.log', type: 'application/octet-stream; foo=bar' })).toBe(true);
  expect(isTextPreviewableFile({ name: 'x.txt', type: 'image/png; foo=bar' })).toBe(false);
  expect(isTextPreviewableFile({ name: 'x.txt', type: '; foo=bar' })).toBe(false);
});

it('never adds a replacement character for a partial code point at the byte limit', async () => {
  for (const remaining of [1, 2, 3]) {
    const prefix = 'a'.repeat(limit - remaining);
    const result = await readAttachmentPreviewText(pastedTextFile(prefix + '🤖'));
    expect(result?.truncated).toBe(true);
    expect(result?.text).toBe(prefix);
  }
  const full = 'a'.repeat(limit - 4) + '🤖';
  expect(await readAttachmentPreviewText(pastedTextFile(full))).toEqual({ text: full, truncated: false });
  expect(await readAttachmentPreviewText(pastedTextFile(full + '!'))).toEqual({ text: full, truncated: true });
});
