import { describe, expect, it } from 'vitest';
import { BUFFER_DEBOUNCE_MS, diffKey, samePathKey } from './model-registry-helpers';

describe('BUFFER_DEBOUNCE_MS', () => {
  it('waits two seconds before saving a recovery buffer', () => {
    expect(BUFFER_DEBOUNCE_MS).toBe(2000);
  });
});

describe('diffKey', () => {
  it('joins the original and modified URIs with ::', () => {
    expect(diffKey('git://workspace:w/HEAD/a.ts', 'file://workspace:w/a.ts')).toBe(
      'git://workspace:w/HEAD/a.ts::file://workspace:w/a.ts'
    );
  });

  it('keeps the order of the pair', () => {
    expect(diffKey('a', 'b')).toBe('a::b');
    expect(diffKey('b', 'a')).toBe('b::a');
    expect(diffKey('a', 'b')).not.toBe(diffKey('b', 'a'));
  });

  it('does not escape :: inside either URI', () => {
    expect(diffKey('a::b', 'c')).toBe('a::b::c');
    expect(diffKey('a', 'b::c')).toBe('a::b::c');
  });

  it('keeps empty URIs as empty sides', () => {
    expect(diffKey('', '')).toBe('::');
    expect(diffKey('a', '')).toBe('a::');
    expect(diffKey('', 'b')).toBe('::b');
  });

  it('starts with the original URI and ::, and ends with :: and the modified URI', () => {
    const original = 'disk://workspace:w/src/index.ts';
    const modified = 'file://workspace:w/src/index.ts';
    const key = diffKey(original, modified);
    expect(key.startsWith(original + '::')).toBe(true);
    expect(key.endsWith('::' + modified)).toBe(true);
  });
});

describe('samePathKey', () => {
  it('turns every backslash into a forward slash', () => {
    expect(samePathKey('D:\\a\\b.svg')).toBe('D:/a/b.svg');
  });

  it('makes both spellings of one Windows path equal', () => {
    expect(samePathKey('D:\\work\\pelican.svg')).toBe(samePathKey('D:/work/pelican.svg'));
  });

  it('leaves a path with forward slashes as it is', () => {
    expect(samePathKey('src/lib/index.ts')).toBe('src/lib/index.ts');
    expect(samePathKey('/Users/me/a.md')).toBe('/Users/me/a.md');
  });

  it('normalises a mixed path', () => {
    expect(samePathKey('D:\\a/b\\c.ts')).toBe('D:/a/b/c.ts');
  });

  it('keeps doubled, leading and trailing separators (one slash per backslash)', () => {
    expect(samePathKey('\\\\server\\share\\x.txt')).toBe('//server/share/x.txt');
    expect(samePathKey('a\\\\b')).toBe('a//b');
    expect(samePathKey('dir\\')).toBe('dir/');
  });

  it('changes nothing but the separators', () => {
    expect(samePathKey('C:\\Users\\Me\\Ünïcode 文件.TXT')).toBe('C:/Users/Me/Ünïcode 文件.TXT');
    expect(samePathKey('d:\\A')).not.toBe(samePathKey('D:\\a'));
  });

  it('returns an empty path as empty', () => {
    expect(samePathKey('')).toBe('');
  });
});
