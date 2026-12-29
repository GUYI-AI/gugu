import { openSearchPanel } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it } from 'vitest';
import { i18n } from '@/i18n/runtime';
import { createDiffController } from '@renderer/lib/codemirror/diff-controller';
import { codePhrases } from '@renderer/lib/codemirror/diff-editor';
import { TextModel } from '@renderer/lib/text-model/text-model';
import { translateSessionMessage } from '@renderer/localization/locale-store';

const cleanups: Array<() => void> = [];
afterEach(async () => { cleanups.forEach(dispose => dispose()); cleanups.length = 0; await i18n.changeLanguage('en-US'); });

it('words the find box and the folded lines in the reader language', async () => {
  await i18n.changeLanguage('zh-CN');
  const lines = Array.from({ length: 30 }, (_, index) => `${index}`).join('\n');
  const original = new TextModel('git://cm-phrases/x.txt', 'plaintext', lines);
  const modified = new TextModel('file:///cm-phrases/x.txt', 'plaintext', `${lines}\nmore`);
  const parent = document.body.appendChild(document.createElement('div'));
  parent.style.height = '300px';
  const controller = createDiffController({
    parent, original, modified, style: 'unified', language: [], dark: false,
    phrases: codePhrases(translateSessionMessage), saved: undefined, save: () => {},
  });
  cleanups.push(() => { controller.destroy(); parent.remove(); });
  openSearchPanel(EditorView.findFromDOM(parent.querySelector<HTMLElement>('.cm-editor')!)!);

  expect(parent.querySelector('.cm-collapsedLines')!.textContent).toMatch(/^\d+ 行没有改动$/);
  const panel = parent.querySelector('.cm-search')!;
  const words = [panel.textContent, ...[...panel.querySelectorAll('[placeholder], [aria-label]')]
    .flatMap(element => [element.getAttribute('placeholder'), element.getAttribute('aria-label')])].join(' ');
  expect(words).toContain('区分大小写');
  expect(words).not.toMatch(/[A-Za-z]/);
});
