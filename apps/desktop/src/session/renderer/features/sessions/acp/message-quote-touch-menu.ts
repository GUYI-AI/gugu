import { isDom } from '@shared/dom-realm'
import { longPressGesture } from '@/lib/longPress';
/**
 * Bubble padding offers the whole-message menu; its text keeps native selection. A file on the strip above the bubble
 * offers its own menu (@@@message-menu-file). The one long press (`longPressGesture`), told what was held.
 */
export function bindMessageQuoteTouchMenu(bubble: HTMLElement, text: HTMLElement, open: (at: { x: number; y: number }, held: Element | null) => void, files?: HTMLElement): () => void {
  let held: Element | null = null;
  const gesture = longPressGesture((at) => {
    bubble.ownerDocument.getSelection()?.removeAllRanges();
    open(at, held);
  }, (target) => {
    held = isDom(target, 'Element') ? target : null;
    if (held && files?.contains(held)) return !!held.closest('[data-message-file]');
    return isDom(target, 'Node') && !text.contains(target) && !held?.closest('a,button,input,textarea,[contenteditable],img');
  });
  const context = (event: MouseEvent) => {
    // Android's own contextmenu for a padding or file hold (before or after our timer) is the hold's, once; a hold
    // starting in the text still belongs to native selection, and a keyboard's menu is its own (any key ends the hold).
    if (!gesture.claim(event.target)) return;
    event.preventDefault(); event.stopImmediatePropagation();
  };
  const hosts = files ? [bubble, files] : [bubble];
  const pointers = ['pointerup', 'pointerleave'] as const, cancels = ['pointercancel', 'touchcancel'] as const;
  for (const host of hosts) {
    host.addEventListener('pointerdown', gesture.down);
    host.addEventListener('pointermove', gesture.move);
    host.addEventListener('contextmenu', context, true);
    for (const type of pointers) host.addEventListener(type, gesture.clear);
    for (const type of cancels) host.addEventListener(type, gesture.cancel);
    host.addEventListener('click', gesture.click, true);
    host.addEventListener('touchstart', gesture.touchStart, { passive: true });
    host.addEventListener('touchend', gesture.touchEnd, { passive: false });
  }
  bubble.ownerDocument.addEventListener('scroll', gesture.clear, true);
  bubble.ownerDocument.addEventListener('keydown', gesture.cancel, true);
  return () => {
    gesture.clear();
    for (const host of hosts) {
      host.removeEventListener('pointerdown', gesture.down);
      host.removeEventListener('pointermove', gesture.move);
      host.removeEventListener('contextmenu', context, true);
      for (const type of pointers) host.removeEventListener(type, gesture.clear);
      for (const type of cancels) host.removeEventListener(type, gesture.cancel);
      host.removeEventListener('click', gesture.click, true);
      host.removeEventListener('touchstart', gesture.touchStart);
      host.removeEventListener('touchend', gesture.touchEnd);
    }
    bubble.ownerDocument.removeEventListener('scroll', gesture.clear, true);
    bubble.ownerDocument.removeEventListener('keydown', gesture.cancel, true);
  };
}
