import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import * as cmView from '@codemirror/view';
import { EditorView } from '@codemirror/view';
import { documentToHtml } from '@gugu/session-chat-ui/markdown-html';
import katex from 'katex';
import { lineNumberSelection, previewSelectionLines, previewSelectionText } from '../../../../../preinstalled-apps/workspace/selection-lines.js';
import { until } from '../../../../../../../tests/support/awaitCondition';

let host: HTMLDivElement, view: EditorView;
afterEach(() => { view?.destroy(); host?.remove(); document.getSelection()?.removeAllRanges(); });

it('selects a source line and a Shift range through the actual Files gutter', async () => {
  await page.viewport(900, 600);
  host = document.createElement('div');
  document.body.append(host);
  view = new EditorView({ parent: host, doc: 'def greet(name):\n    title = "Hi"\n    message = title + name\n    return message', extensions: [lineNumberSelection({ view: cmView }), cmView.drawSelection()] });
  await until('the editor paints its line numbers', () => [...host.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].some(el => el.textContent === '4'));
  const number = (n: number) => [...host.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].find(el => el.textContent === String(n))!;
  await page.elementLocator(number(2)).click();
  expect(view.state.selection.main.from).toBe(view.state.doc.line(2).from);
  expect(view.state.selection.main.to).toBe(view.state.doc.line(2).to);
  await page.elementLocator(number(4)).click({ modifiers: ['Shift'] });
  expect(view.state.selection.main.from).toBe(view.state.doc.line(2).from);
  expect(view.state.selection.main.to).toBe(view.state.doc.line(4).to);
});

it('excludes the untouched next paragraph when a real triple-click selection ends at its start', async () => {
  await page.viewport(900, 600);
  host = document.createElement('div');
  host.innerHTML = `<div class="gg-md">${documentToHtml('# 引用验收\n\n本目录用于临时引用验收，记录本次提交的简要说明。\n\n第二段保留独立的源行。', { trust: 'chat', sourceLines: true })}</div>`;
  document.body.append(host);
  const first = host.querySelector<HTMLElement>('[data-line="3-3"]')!;
  const next = host.querySelector<HTMLElement>('[data-line="5-5"]')!;
  await page.elementLocator(first).tripleClick();
  const selection = document.getSelection()!;
  expect(selection.toString()).toContain(first.textContent);
  expect(selection.toString()).not.toContain(next.textContent);
  const range = selection.getRangeAt(0);
  expect([next, next.firstChild]).toContain(range.endContainer);
  expect(range.endOffset).toBe(0);
  expect(previewSelectionLines(range)).toEqual([3, 3]);
  // An end point before the first text character is the same boundary as the block's own offset 0.
  range.setEnd(next.firstChild!, 0);
  expect(previewSelectionLines(range)).toEqual([3, 3]);
  range.setEnd(next, 0);
  expect(previewSelectionLines(range)).toEqual([3, 3]);
  range.setEnd(next.firstChild!, 1);
  expect(previewSelectionLines(range), 'a genuinely selected next character includes its source line').toEqual([3, 5]);
});

it('says a formula in a preview selection once, as its TeX', () => {
  host = document.createElement('div');
  // The preview's own drawing, and KaTeX's MathML form.
  host.innerHTML = `<div class="gg-md">${documentToHtml('上确界 $\\sup a_n$ 就是极限。', { trust: 'chat', sourceLines: true })}`
    + `<div data-line="3-3">${katex.renderToString('L-\\varepsilon', { displayMode: true, output: 'htmlAndMathml' })}</div></div>`;
  document.body.append(host);
  const range = document.createRange();
  range.selectNodeContents(host.querySelector('[data-line="1-1"]')!);
  expect(range.toString(), 'the page itself says it twice').toMatch(/\\sup a_n.*sup/);
  expect(previewSelectionText(range)).toBe('上确界 $\\sup a_n$ 就是极限。');
  range.selectNodeContents(host.querySelector('.gg-md')!);
  expect(previewSelectionText(range)).toBe('上确界 $\\sup a_n$ 就是极限。$$L-\\varepsilon$$');
  const display = host.querySelector('.katex-display .katex-html')!;
  range.selectNodeContents(display);
  expect(previewSelectionText(range)).toBe('$$L-\\varepsilon$$');
});

it('reads each selected word on the source line it was written on, whatever block holds it', () => {
  host = document.createElement('div');
  document.body.append(host);
  const lineOf = (markdown: string, words: string) => {
    host.innerHTML = `<div class="gg-md">${documentToHtml(markdown, { trust: 'chat', sourceLines: true })}</div>`;
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const at = node.data.indexOf(words);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + words.length);
      return previewSelectionLines(range);
    }
    throw new Error(`not rendered: ${words}`);
  };
  // A loose list item's paragraph sits between the newlines HTML puts around it; they are not lines of the file.
  expect(lineOf('- **Pivot**: drop a table in.\n\n  ![chart](a.png)\n- next\n', 'drop a table')).toEqual([1, 1]);
  expect(lineOf('x\n\n- a\n\n  ![pic](a.png)\n- b item\n\n  more of b\n', 'b item')).toEqual([6, 6]);
  expect(lineOf('x\n\n> quoted\n> more\n', 'quoted')).toEqual([3, 3]);
  expect(lineOf('x\n\n> first\n>\n> second\n', 'first')).toEqual([3, 3]);
  // A code block's body starts after its fence; its language label is no line.
  expect(lineOf('x\n\n```js\nconst a = 1\nconst b = 2\n```\n', 'const a')).toEqual([4, 4]);
  expect(lineOf('x\n\n```js\nconst a = 1\nconst b = 2\n```\n', 'const b')).toEqual([5, 5]);
  expect(lineOf('intro\n\n- one\n- two\n- three\n', 'three')).toEqual([5, 5]);
  expect(lineOf('x\n\n| h1 | h2 |\n| --- | --- |\n| c1 | c2 |\n| d1 | d2 |\n', 'd2')).toEqual([6, 6]);
  expect(lineOf('x\n\nline a\nline b\n', 'line b')).toEqual([4, 4]);
});
