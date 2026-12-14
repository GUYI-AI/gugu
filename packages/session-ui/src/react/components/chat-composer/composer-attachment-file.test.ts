import { expect, it } from 'vitest';
import { formatAttachmentSize } from './composer-attachment-file';

it('promotes a rounded 1024 to the next attachment unit when available', () => {
  expect(formatAttachmentSize(1023)).toBe('1023 B');
  expect(formatAttachmentSize(1024)).toBe('1.0 KB');
  expect(formatAttachmentSize(1_048_524)).toBe('1023.9 KB');
  expect(formatAttachmentSize(1_048_525)).toBe('1.0 MB');
  expect(formatAttachmentSize(1024 ** 3 - 1)).toBe('1.0 GB');
});
