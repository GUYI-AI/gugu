import { useLayoutEffect, type RefObject } from 'react';
import './composer-preedit.css';

const HELD = 'data-preedit-held';
const ONE_LINE = 'data-preedit-line';

/** While the IME shows letters that are not the words yet (pinyin), the composer keeps its layout: a one-line draft
 * stays on its line and the tools stay put, until the composition ends. Text that is already words, a dictated
 * Chinese sentence, grows the composer as it goes. Call before the hooks that lay the composer out. */
export function usePreeditHold(root: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const node = root.current;
    const editor = node?.querySelector<HTMLElement>('[contenteditable]');
    if (!node || !editor) return;
    const release = () => {
      node.removeAttribute(HELD);
      node.removeAttribute(ONE_LINE);
      editor.scrollLeft = 0;
    };
    // Fires before the editor shows the letters, so the height read here is the one without them.
    const update = (event: CompositionEvent) => {
      if (!/^[a-z' ]*$/i.test(event.data)) return release();
      if (node.hasAttribute(HELD)) return;
      node.setAttribute(HELD, '');
      node.toggleAttribute(ONE_LINE, editor.offsetHeight <= parseFloat(getComputedStyle(editor).lineHeight) + 1);
    };
    editor.addEventListener('compositionupdate', update);
    editor.addEventListener('compositionend', release);
    editor.addEventListener('blur', release);
    return () => {
      editor.removeEventListener('compositionupdate', update);
      editor.removeEventListener('compositionend', release);
      editor.removeEventListener('blur', release);
      release();
    };
  }, [root]);
}

/** An emptied draft (sent while composing) has nothing left to hold. */
export function holdsLayout(root: HTMLElement, editor: HTMLElement): boolean {
  return root.hasAttribute(HELD) && !!editor.textContent;
}
