import { json } from '@codemirror/lang-json';
import { EditorView } from '@codemirror/view';
import { expect, it } from 'vitest';
import { codeHighlighting } from '@renderer/lib/codemirror/theme';
import workspaceCss from '../../../../../preinstalled-apps/workspace/style.css?raw';

it('colors JSON values directly inside the Files editor and follows a palette change', () => {
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = workspaceCss;
  const host = document.body.appendChild(document.createElement('div'));
  host.className = 'editor';
  const view = new EditorView({ parent: host, doc: '{"name":"sample","count":8}', extensions: [json(), codeHighlighting] });
  try {
    const tokens = [...view.contentDOM.querySelectorAll('.cm-line span')];
    const value = tokens.find(token => token.textContent === '"sample"');
    const number = tokens.find(token => token.textContent === '8');
    expect(value).toBeDefined();
    expect(number).toBeDefined();
    for (const [stringColor, numberColor] of [['rgb(120, 10, 30)', 'rgb(30, 80, 20)'], ['rgb(250, 185, 220)', 'rgb(190, 240, 170)']]) {
      host.style.setProperty('--em-syntax-string', stringColor);
      host.style.setProperty('--em-syntax-number', numberColor);
      expect(getComputedStyle(value!).color).toBe(stringColor);
      expect(getComputedStyle(number!).color).toBe(numberColor);
    }
  } finally {
    view.destroy();
    host.remove();
    style.remove();
  }
});
