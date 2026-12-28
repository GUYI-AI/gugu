/** @jsxImportSource solid-js */
import type { SessionPatch } from '@gugu/session-core/acp';
import { expect, it } from 'vitest';
import { createChatContext } from '../chat-context';
import { mountRecordedFileDiff } from '../components/rows/tools/diff/recorded-file-diff';

const patch = (text: string, scope: SessionPatch['scope'] = 'file'): SessionPatch => ({
  scope, changes: [{ operation: 'modify', path: 'a.ts' }],
  patch: { format: 'git_patch', text: `--- a/a.ts\n+++ b/a.ts\n${text}` },
});

it('numbers the lines, says how many were left out instead of @@, and starts all code at one edge', () => {
  const context = createChatContext({ locale: () => 'en-US' });
  const host = document.body.appendChild(document.createElement('div'));
  host.style.width = '480px';
  const view = mountRecordedFileDiff(host, context, { turnId: 't', path: 'a.ts', patches: [
    patch('@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n@@ -9 +9,2 @@\n nine\n+ten\n\\ No newline at end of file\n'),
  ] }, () => {});
  try {
    const rows = [...host.querySelectorAll<HTMLElement>('[data-patch-row]')];
    const text = (row: HTMLElement) => (row.lastElementChild as HTMLElement).innerText;
    expect(rows.map(row => [row.dataset.patchRow, row.firstElementChild!.textContent, row.offsetHeight === 0 ? null : text(row)])).toEqual([
      ['hunk', '', null], ['context', '1', 'one'], ['remove', '', 'two'], ['add', '2', 'TWO'],
      ['hunk', '', '6 unchanged lines'], ['context', '9', 'nine'], ['add', '10', 'ten'], ['meta', '', 'No line break at the end of the file'],
    ]);
    const edges = rows.filter(row => row.offsetHeight > 0).map(row => Math.round(row.lastElementChild!.getBoundingClientRect().left));
    expect(new Set(edges).size).toBe(1);
  } finally {
    view.dispose(); context.dispose(); host.remove();
  }
});

it('gives two edits of one file the same code edge, and a fragment neither numbers nor a count', () => {
  const context = createChatContext({ locale: () => 'en-US' });
  const host = document.body.appendChild(document.createElement('div'));
  host.style.width = '480px';
  const mount = (patches: SessionPatch[]) => mountRecordedFileDiff(host, context, { turnId: 't', path: 'a.ts', patches }, () => {});
  const shown = () => [...host.querySelectorAll<HTMLElement>('[data-patch-row]')].filter(row => row.offsetHeight > 0);
  let view = mount([patch('@@ -7 +7 @@\n-a\n+b\n'), patch('@@ -1007 +1007 @@\n-c\n+d\n')]);
  try {
    expect(new Set(shown().map(row => Math.round(row.lastElementChild!.getBoundingClientRect().left))).size).toBe(1);
    view.dispose();
    view = mount([patch('@@ -1 +1 @@\n-a\n+b\n@@ -1 +1 @@\n-c\n+d\n', 'fragment')]);
    expect(shown().map(row => row.innerText.replace(/\s/g, ''))).toEqual(['−a', '+b', '…', '−c', '+d']);
  } finally {
    view.dispose(); context.dispose(); host.remove();
  }
});
