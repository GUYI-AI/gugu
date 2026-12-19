/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest';
import type { HtmlBlock } from './document';
import { parseMarkdownToBlocks } from './parse';
import { inferCodeLanguage } from './code-language';

/** The language a code block's head says, and the class its code is coloured by, as the transcript draws the block. */
function drawn(markdown: string): { label: string | null | undefined; code: string } {
  const run = document.createElement('div');
  run.innerHTML = parseMarkdownToBlocks('t', markdown).filter((block): block is HtmlBlock => block.kind === 'html')[0]!.html;
  return { label: run.querySelector('.gg-md-code-head > span')?.textContent, code: run.querySelector('.gg-md-code pre > code')!.className };
}

describe('the language a code block names none of', () => {
  it.each([
    ['ssh -F ~/YellowPage/ssh_config juma2', 'bash'],
    ['su - wcc\nwcc', 'bash'],
    ['#!/usr/bin/env bash\necho hi', 'bash'],
    ['export PATH=$HOME/bin:$PATH', 'bash'],
    ['$ pnpm install\n$ pnpm test', 'bash'],
    ['{"host": "example", "port": 2222}', 'json'],
    ['[\n  1,\n  2\n]', 'json'],
    ['export function f(x: number): string {\n  return String(x);\n}', 'ts'],
    ['interface Point { x: number; y: number }', 'ts'],
    ['const total = items.reduce((sum, item) => sum + item, 0);', 'js'],
    ['def greet(name):\n    print(name)', 'python'],
    ['<div class="card">\n  <p>hi</p>\n</div>', 'html'],
    ['--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b', 'diff'],
  ])('reads %j as %s', (code, language) => {
    expect(inferCodeLanguage(code)).toBe(language);
  });

  it.each([
    ['These are the steps I took yesterday.'],
    ['wcc'],
    ['hello'],
    ['ls'],
    ['cd into the folder and run the tests.'],
    ['{ not json'],
    [''],
  ])('says text when the rules are not sure of %j', (code) => {
    expect(inferCodeLanguage(code)).toBe('text');
  });
});

describe('a code block in the transcript', () => {
  it('heads one with no language by the one its text reads as, coloured as that language', () => {
    expect(drawn('```\nsu - wcc\nwcc\n```')).toEqual({ label: 'bash', code: 'language-bash' });
    expect(drawn('```\n{"port": 2222}\n```')).toEqual({ label: 'json', code: 'language-json' });
    expect(drawn('```\nThese are the steps I took yesterday.\n```')).toEqual({ label: 'text', code: '' });
  });

  it('keeps the language its fence names, whatever its text reads as', () => {
    expect(drawn('```python\nsu - wcc\n```')).toEqual({ label: 'python', code: 'language-python' });
    expect(drawn('```text\n{"port": 2222}\n```')).toEqual({ label: 'text', code: 'language-text' });
  });
});
