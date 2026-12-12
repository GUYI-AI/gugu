import { describe, expect, it } from 'vitest';
import { WORKSPACE_TEXT_MAX_BYTES } from '@gugu/core/shared/workspaceUpload.mjs';
import { base64ToBytes as fromBase64, bytesToBase64 as toBase64 } from '@shared/lib/base64';
import { canonical, diffOnce, jsonEditRefusal } from './open-file-codec';

/**
 * The open file's pure helpers as they behave today: anchors carry Yjs positions as base64, JSON replicas are compared
 * through `canonical`, a replay re-applies `diffOnce`'s one replacement, and a JSON `edit` refusal reads like a text one.
 */

describe('toBase64 / fromBase64', () => {
  it('round-trips empty input', () => {
    expect(toBase64(new Uint8Array(0))).toBe('');
    expect([...fromBase64('')]).toEqual([]);
  });

  it('round-trips non-ASCII text as its UTF-8 bytes', () => {
    const text = 'héllo wörld ✓ \u{1F600}';
    const encoded = toBase64(new TextEncoder().encode(text));
    expect(encoded).toBe('aMOpbGxvIHfDtnJsZCDinJMg8J+YgA==');
    expect(new TextDecoder().decode(fromBase64(encoded))).toBe(text);
  });

  it('round-trips every byte value', () => {
    const all = Array.from({ length: 256 }, (_, i) => i);
    expect([...fromBase64(toBase64(Uint8Array.from(all)))]).toEqual(all);
  });

  it('writes standard padded base64 (`+`, `/`, `=`), never `:`', () => {
    expect(toBase64(Uint8Array.from([0x68, 0x69]))).toBe('aGk=');
    expect(toBase64(Uint8Array.from([0xff, 0x00, 0x80]))).toBe('/wCA');
    expect(toBase64(Uint8Array.from([0xfb, 0xff]))).toBe('+/8=');
    expect([...fromBase64('+/8=')]).toEqual([0xfb, 0xff]);
  });

  it('throws on text that is not base64', () => {
    expect(() => fromBase64('not base64!')).toThrow();
  });
});

describe('canonical', () => {
  it('writes every object key in one order, whatever order the keys arrived in', () => {
    expect(canonical({ b: 1, a: 2, c: 3 })).toBe('{"a":2,"b":1,"c":3}');
    expect(canonical({ c: 3, a: 2, b: 1 })).toBe(canonical({ a: 2, b: 1, c: 3 }));
  });

  it('orders by UTF-16 code unit, not by locale', () => {
    expect(canonical({ a: 1, B: 2, _: 3, Z: 4 })).toBe('{"B":2,"Z":4,"_":3,"a":1}');
    expect(canonical({ 'é': 1, z: 2 })).toBe('{"z":2,"é":1}');
  });

  it('puts integer-like keys first, in numeric order (an object keeps them so after the sort)', () => {
    expect(canonical({ b: 1, '10': 'ten', a: 2, '9': 'nine' })).toBe('{"9":"nine","10":"ten","a":2,"b":1}');
  });

  it('orders nested objects, including objects inside arrays', () => {
    expect(canonical({ z: { y: 1, x: { q: 1, p: 2 } }, a: [{ d: 1, c: 2 }, 3] })).toBe(
      '{"a":[{"c":2,"d":1},3],"z":{"x":{"p":2,"q":1},"y":1}}',
    );
  });

  it('keeps arrays in their order', () => {
    expect(canonical([3, 1, 2])).toBe('[3,1,2]');
    expect(canonical([{ b: 1, a: 2 }, { d: 1, c: 2 }])).toBe('[{"a":2,"b":1},{"c":2,"d":1}]');
  });

  it('writes primitives and null as JSON does', () => {
    expect(canonical('x')).toBe('"x"');
    expect(canonical(1)).toBe('1');
    expect(canonical(true)).toBe('true');
    expect(canonical(null)).toBe('null');
    expect(canonical({ b: null, a: 0, c: '' })).toBe('{"a":0,"b":null,"c":""}');
    expect(canonical({})).toBe('{}');
    expect(canonical([])).toBe('[]');
  });

  it('drops undefined fields, and gives undefined for undefined itself', () => {
    expect(canonical({ b: 1, a: undefined })).toBe('{"b":1}');
    expect(canonical([undefined])).toBe('[null]');
    expect(canonical(undefined)).toBeUndefined();
  });

  it('writes a value with toJSON as what toJSON returns', () => {
    expect(canonical({ when: new Date(0) })).toBe('{"when":"1970-01-01T00:00:00.000Z"}');
    expect(canonical({ b: { toJSON: () => ({ y: 1, x: 2 }) }, a: 1 })).toBe('{"a":1,"b":{"x":2,"y":1}}');
  });

  it('writes a Map or Set as an empty object', () => {
    expect(canonical(new Map([['a', 1]]))).toBe('{}');
    expect(canonical(new Set([1]))).toBe('{}');
  });
});

describe('diffOnce', () => {
  /** What a replay does with the answer: one replacement at `at`. */
  const apply = (before: string, change: { at: number; removed: string; inserted: string }) =>
    before.slice(0, change.at) + change.inserted + before.slice(change.at + change.removed.length);

  it('says null when nothing changed', () => {
    expect(diffOnce('', '')).toBeNull();
    expect(diffOnce('same', 'same')).toBeNull();
  });

  it('finds an insert', () => {
    expect(diffOnce('abc', 'abXc')).toEqual({ at: 2, removed: '', inserted: 'X' });
    expect(diffOnce('', 'abc')).toEqual({ at: 0, removed: '', inserted: 'abc' });
    expect(diffOnce('abc', 'abcde')).toEqual({ at: 3, removed: '', inserted: 'de' });
    expect(diffOnce('abc', 'Xabc')).toEqual({ at: 0, removed: '', inserted: 'X' });
  });

  it('finds a delete', () => {
    expect(diffOnce('abXc', 'abc')).toEqual({ at: 2, removed: 'X', inserted: '' });
    expect(diffOnce('abc', '')).toEqual({ at: 0, removed: 'abc', inserted: '' });
  });

  it('finds a replacement', () => {
    expect(diffOnce('hello world', 'hello there')).toEqual({ at: 6, removed: 'world', inserted: 'there' });
    expect(diffOnce('abc', 'xyz')).toEqual({ at: 0, removed: 'abc', inserted: 'xyz' });
  });

  it('spans every change in one replacement, from the first difference to the last', () => {
    expect(diffOnce('a1b2c', 'aXbYc')).toEqual({ at: 1, removed: '1b2', inserted: 'XbY' });
  });

  it('takes the common prefix first, so a repeated run grows or shrinks at its end', () => {
    expect(diffOnce('aaa', 'aaaa')).toEqual({ at: 3, removed: '', inserted: 'a' });
    expect(diffOnce('aaaa', 'aaa')).toEqual({ at: 3, removed: 'a', inserted: '' });
    expect(diffOnce('abcabc', 'abc')).toEqual({ at: 3, removed: 'abc', inserted: '' });
    expect(diffOnce('ab', 'aab')).toEqual({ at: 1, removed: '', inserted: 'a' });
  });

  it('works in UTF-16 code units, so it may split a surrogate pair', () => {
    expect(diffOnce('\u{1F600}', '\u{1F601}')).toEqual({ at: 1, removed: '\uDE00', inserted: '\uDE01' });
  });

  it('gives the replacement that turns before into after', () => {
    const pairs: [string, string][] = [
      ['abc', 'abXc'],
      ['abXc', 'abc'],
      ['hello world', 'hello there'],
      ['aaa', 'aaaa'],
      ['abcabc', 'abc'],
      ['', 'new'],
      ['old', ''],
      ['\u{1F600}', '\u{1F601}'],
    ];
    for (const [before, after] of pairs) {
      const change = diffOnce(before, after);
      expect(change).not.toBeNull();
      if (change) expect(apply(before, change)).toBe(after);
    }
  });
});

describe('jsonEditRefusal', () => {
  const fields = (error: Error) => {
    const coded = error as Error & { code?: string; detail?: unknown };
    return { isError: error instanceof Error, code: coded.code, message: error.message, hasDetail: 'detail' in coded, detail: coded.detail };
  };

  it('content-changed: old is not in the file', () => {
    expect(fields(jsonEditRefusal({ error: 'content-changed' }))).toEqual({
      isError: true,
      code: 'content-changed',
      message: 'old is not in the file (it changed, or it does not match exactly)',
      hasDetail: true,
      detail: { reason: 'old-not-found' },
    });
  });

  it('ambiguous: old matches more than once', () => {
    expect(fields(jsonEditRefusal({ error: 'ambiguous' }))).toEqual({
      isError: true,
      code: 'ambiguous',
      message: 'old matches more than once; include more context',
      hasDetail: true,
      detail: { reason: 'old-matches-many' },
    });
  });

  it('too-large: names the size limit, with no detail', () => {
    expect(fields(jsonEditRefusal({ error: 'too-large' }))).toEqual({
      isError: true,
      code: 'too-large',
      message: `the edit would take the file past ${WORKSPACE_TEXT_MAX_BYTES} bytes; nothing was changed`,
      hasDetail: false,
      detail: undefined,
    });
  });

  it('a known error ignores the message beside it', () => {
    expect(jsonEditRefusal({ error: 'ambiguous', message: 'something else' }).message).toBe('old matches more than once; include more context');
  });

  it('anything else is invalid, quoting the message', () => {
    expect(fields(jsonEditRefusal({ error: 'not-an-object', message: 'the root is an array' }))).toEqual({
      isError: true,
      code: 'invalid',
      message: 'the edit would not leave a JSON object (the root is an array); nothing was changed',
      hasDetail: false,
      detail: undefined,
    });
  });

  it('anything else is invalid, quoting the error when there is no message', () => {
    expect(jsonEditRefusal({ error: 'not-an-object' }).message).toBe('the edit would not leave a JSON object (not-an-object); nothing was changed');
    expect(jsonEditRefusal({ error: 'not-an-object' })).toHaveProperty('code', 'invalid');
  });

  it('with neither error nor message, says undefined', () => {
    expect(fields(jsonEditRefusal({}))).toEqual({
      isError: true,
      code: 'invalid',
      message: 'the edit would not leave a JSON object (undefined); nothing was changed',
      hasDetail: false,
      detail: undefined,
    });
  });
});
