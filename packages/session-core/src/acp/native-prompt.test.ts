import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { nativePromptDigest, nativePromptMeta, recordedPromptDigest } from './native-prompt';
import { HOST_PROMPT_HASH } from './native-prompt-key';

// The digest is stored in session records (`_meta` receipts) and compared with digests taken later, so it must stay the
// node:crypto SHA-256 hex it was before this module hashed without node:crypto (the iOS agent bundle runs in JavaScriptCore).
const before = (text: string) => createHash('sha256').update(text).digest('hex');

const inputs = [
  '',
  'abc',
  'hello\nworld\r\n',
  '帮我整理一下今天的会议纪要，发到群里',
  '混合 text 与 emoji 🙂👍🏽 and \u0000 control',
  'lone surrogate \ud800 here',
  '<gugu_session_context>\n上下文\n</gugu_session_context>\n\n正文',
  'x'.repeat(1_000_003),
  '长文本'.repeat(200_000),
];

describe('native prompt digest', () => {
  it.each(inputs.map((text, index) => [index, text] as const))('input %i: same bytes as node:crypto SHA-256', (_index, text) => {
    expect(nativePromptDigest(text)).toBe(before(text));
  });

  it('is the standard SHA-256 hex', () => {
    expect(nativePromptDigest('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(nativePromptDigest('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('keeps the receipts a host and a record compute', () => {
    expect(nativePromptMeta([{ type: 'text', text: '你好' }])).toEqual({ [HOST_PROMPT_HASH]: before('你好') });
    expect(recordedPromptDigest({ text: 'a', content: [{ type: 'text', text: '第一段' }, { type: 'text', text: 'second' }] })).toBe(before('第一段\nsecond'));
  });
});
