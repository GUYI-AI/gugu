import { isDom } from '@shared/dom-realm'
import { longPressGesture } from '@/lib/longPress';
/** Bubble padding offers the whole-message menu; its text keeps native selection. The one long press (`longPressGesture`). */
export function bindMessageQuoteTouchMenu(bubble: HTMLElement, text: HTMLElement, open: (at: { x: number; y: number }) => void): () => void {
  const gesture = longPressGesture((at) => {
    bubble.ownerDocument.getSelection()?.removeAllRanges();
    open(at);
  }, (target) => isDom(target, 'Node') && !text.contains(target)
    && !(isDom(target, 'Element') && target.closest('a,button,input,textarea,[contenteditable],img')));
  const context = (event: MouseEvent) => {
    // Android may deliver its contextmenu before our hold timer. Claim a padding
    // hold once; a hold starting in the text still belongs to native selection.
    if (!gesture.claim()) return;
    event.preventDefault(); event.stopImmediatePropagation();
  };
  const pointers = ['pointerup', 'pointercancel', 'pointerleave'] as const;
  bubble.addEventListener('pointerdown', gesture.down);
  bubble.addEventListener('pointermove', gesture.move);
  bubble.addEventListener('contextmenu', context, true);
  for (const type of pointers) bubble.addEventListener(type, gesture.clear);
  bubble.addEventListener('click', gesture.click, true);
  bubble.addEventListener('touchstart', gesture.touchStart, { passive: true });
  bubble.addEventListener('touchend', gesture.touchEnd, { passive: false });
  bubble.ownerDocument.addEventListener('scroll', gesture.clear, true);
  return () => {
    gesture.clear();
    bubble.removeEventListener('pointerdown', gesture.down);
    bubble.removeEventListener('pointermove', gesture.move);
    bubble.removeEventListener('contextmenu', context, true);
    for (const type of pointers) bubble.removeEventListener(type, gesture.clear);
    bubble.removeEventListener('click', gesture.click, true);
    bubble.removeEventListener('touchstart', gesture.touchStart);
    bubble.removeEventListener('touchend', gesture.touchEnd);
    bubble.ownerDocument.removeEventListener('scroll', gesture.clear, true);
  };
}
