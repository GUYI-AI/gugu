import { afterEach, describe, expect, it } from 'vitest';
import { pageCopyScript } from '@shared/browser-page-copy';

/** As the page runs it: the script a viewer's copy or cut is, in a real document. */
const take = (cut: boolean, most = 100) => (0, eval)(pageCopyScript(cut, most)) as string | null;
const field = (type: string, value: string) => {
  const input = document.body.appendChild(Object.assign(document.createElement('input'), { type, value }));
  input.focus();
  input.select();
  return input;
};
/** An editor that takes copy and cut itself, as the code editors on the web do. */
const editor = (text: string) => {
  const input = field('text', text);
  const own = (event: ClipboardEvent) => {
    event.preventDefault();
    event.clipboardData!.setData('text/plain', input.value);
    if (event.type === 'cut') input.value = '';
  };
  input.addEventListener('copy', own);
  input.addEventListener('cut', own);
  return input;
};
afterEach(() => document.body.replaceChildren());

describe('what a viewer\'s copy or cut takes from a page', () => {
  it('takes the selection, and a cut removes it', () => {
    const input = field('text', 'words');
    expect(take(false)).toBe('words');
    expect(input.value).toBe('words');
    expect(take(true)).toBe('words');
    expect(input.value).toBe('');
  });

  it('never takes a password', () => {
    const input = field('password', 'secret');
    expect(take(false)).toBe('');
    expect(take(true)).toBe('');
    expect(input.value).toBe('secret');
  });

  it('leaves more than the limit where it is, also in an editor that cuts by itself', () => {
    const plain = field('text', 'a long sentence');
    expect(take(true, 5)).toBeNull();
    expect(plain.value).toBe('a long sentence');
    document.body.replaceChildren();
    const own = editor('a long sentence');
    expect(take(true, 5)).toBeNull();
    expect(own.value).toBe('a long sentence');
    expect(take(true)).toBe('a long sentence');
    expect(own.value).toBe('');
  });

  it('reaches the field inside a component\'s own tree and a frame of the same site', async () => {
    const root = document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' });
    const inner = root.appendChild(Object.assign(document.createElement('input'), { value: 'in the component' }));
    inner.focus();
    inner.select();
    expect(take(false)).toBe('in the component');
    const frame = document.body.appendChild(document.createElement('iframe'));
    const area = frame.contentDocument!.body.appendChild(frame.contentDocument!.createElement('textarea'));
    area.value = 'in the frame';
    area.focus();
    area.select();
    expect(take(false)).toBe('in the frame');
  });
});
