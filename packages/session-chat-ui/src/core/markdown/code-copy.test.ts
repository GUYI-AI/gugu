// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { documentToHtml } from './to-html';
import { copyCodeOnClick } from './code-copy';

afterEach(() => { document.body.replaceChildren(); vi.useRealTimers(); });

function painted(markdown: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = documentToHtml(markdown, { trust: 'chat' });
  document.body.append(root);
  return root;
}

describe('a code block copy button, on every surface', () => {
  it('writes the code as written, without the fence line break, and marks the button copied', async () => {
    vi.useFakeTimers();
    const root = painted('```js\nconst a = 1;\n  return a;\n```\n');
    const button = root.querySelector('[data-gg-copy]')!;
    const write = vi.fn(async (_code: string) => {});
    const failed = vi.fn();
    expect(copyCodeOnClick(button, write, failed)).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith('const a = 1;\n  return a;');
    await vi.waitFor(() => expect(button.hasAttribute('data-copied')).toBe(true));
    vi.advanceTimersByTime(1500);
    expect(button.hasAttribute('data-copied')).toBe(false);
    expect(failed).not.toHaveBeenCalled();
  });

  it('hands a refused write to the surface and does not say copied', async () => {
    const root = painted('```\nx\n```\n');
    const button = root.querySelector('[data-gg-copy]')!;
    const refusal = new Error('clipboard refused');
    const failed = vi.fn();
    copyCodeOnClick(button, () => Promise.reject(refusal), failed);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledExactlyOnceWith(refusal));
    expect(button.hasAttribute('data-copied')).toBe(false);
  });

  it('leaves clicks that are not on a copy button to the surface', () => {
    const root = painted('```\nx\n```\n');
    const write = vi.fn();
    expect(copyCodeOnClick(root.querySelector('pre')!, write, vi.fn())).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});
