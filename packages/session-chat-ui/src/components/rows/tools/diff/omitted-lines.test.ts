import type { SessionPatch } from '@gugu/session-core/acp';
import { expect, it } from 'vitest';
import { omittedLines, parsePatchRows } from './diff-lines';

const rows = (text: string, scope: SessionPatch['scope'] = 'file') => parsePatchRows({
  scope, changes: [{ operation: 'modify', path: 'a.ts' }], patch: { format: 'git_patch', text },
});

it('counts the lines left out before each hunk, in the changed file', () => {
  const omitted = omittedLines(rows('@@ -5,2 +5,3 @@ class A\n one\n+two\n three\n@@ -20 +21,2 @@\n-x\n+y\n+z\n@@ -24,1 +23,0 @@\n-gone\n@@ -31 +30 @@\n-p\n+q\n'));
  // 1–4, then 8–20, then 23 (the removed line stood after it), then 24–29.
  expect([...omitted.entries()]).toEqual([[0, 4], [4, 13], [8, 1], [10, 6]]);
});

it('counts nothing before a file recorded from its first line, nor for a fragment', () => {
  expect([...omittedLines(rows('@@ -0,0 +1,2 @@\n+one\n+two\n')).values()]).toEqual([0]);
  expect(omittedLines(rows('@@ -5 +5 @@\n-a\n+b\n', 'fragment')).size).toBe(0);
});
