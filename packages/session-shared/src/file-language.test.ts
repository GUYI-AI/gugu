import { describe, expect, it } from 'vitest';
import { fileLanguage } from './file-language';

describe('fileLanguage', () => {
  it('resolves the same JavaScript and TypeScript modules across paths and cases', () => {
    for (const ext of ['js', 'cjs', 'mjs']) expect(fileLanguage('/src/app.' + ext)).toBe('javascript');
    for (const ext of ['ts', 'cts', 'mts']) expect(fileLanguage('C:\\src\\app.' + ext.toUpperCase())).toBe('typescript');
    expect(fileLanguage('component.tsx')).toBe('tsx');
    expect(fileLanguage('component.jsx')).toBe('jsx');
  });

  it('does not infer an extension from an entire path segment, but preserves bare language aliases', () => {
    expect(fileLanguage('src/py')).toBeUndefined();
    expect(fileLanguage('C:\\src\\TS')).toBeUndefined();
    expect(fileLanguage('py')).toBe('python');
    expect(fileLanguage('a/Dockerfile')).toBe('dockerfile');
    expect(fileLanguage('a/Makefile')).toBe('makefile');
  });

  it('recognizes build filenames without matching directories or unknown suffixes', () => {
    expect(fileLanguage('infra/Dockerfile.dev')).toBe('dockerfile');
    expect(fileLanguage('GNUmakefile')).toBe('makefile');
    expect(fileLanguage('dockerfiles/example.ts')).toBe('typescript');
    expect(fileLanguage('example.unknown')).toBeUndefined();
    expect(fileLanguage('example.constructor')).toBeUndefined();
  });
});
