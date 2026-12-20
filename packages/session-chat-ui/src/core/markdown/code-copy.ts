/**
 * code-copy — what a code block's copy button does, on every surface that paints the shared pipeline's HTML (the
 * transcript, a chat bubble, a document, an App page).
 *
 * `codeFigure` (to-html.ts) draws the button (`[data-gg-copy]`) in the block's head; each surface hands its clicks here
 * with its own clipboard writer and its own way to say a failure. What is copied is the code as written: the line
 * break that ends its last line is the fence's, not the code's.
 */

import { COPY_CONFIRMATION_MS } from '@gugu/session-shared/copy-confirmation';

/** Answers a click on a code block's copy button; false when the click was not on one. The write starts in the click. */
export function copyCodeOnClick(target: Element, write: (code: string) => Promise<unknown>, failed: (error: unknown) => void): boolean {
  const button = target.closest('[data-gg-copy]');
  if (!button) return false;
  const code = (button.closest('.gg-md-code')?.querySelector('pre')?.textContent ?? '').replace(/\n$/, '');
  void write(code).then(() => {
    button.setAttribute('data-copied', '');
    setTimeout(() => button.removeAttribute('data-copied'), COPY_CONFIRMATION_MS);
  }, failed);
  return true;
}
