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
  const listeners: Array<[string, EventListener, AddEventListenerOptions | boolean | undefined]> = [
    ['pointerdown', gesture.down as EventListener, undefined],
    ['pointermove', gesture.move as EventListener, undefined],
    ['contextmenu', context as EventListener, true],
    ['pointerup', gesture.clear, undefined], ['pointercancel', gesture.clear, undefined], ['pointerleave', gesture.clear, undefined],
    ['click', gesture.click as EventListener, true],
    ['touchstart', gesture.touchStart as EventListener, { passive: true }],
    ['touchend', gesture.touchEnd as EventListener, { passive: false }],
  ];
  for (const [type, listener, options] of listeners) bubble.addEventListener(type, listener, options);
  bubble.ownerDocument.addEventListener('scroll', gesture.clear, true);
  return () => {
    gesture.clear();
    for (const [type, listener, options] of listeners) bubble.removeEventListener(type, listener, options);
    bubble.ownerDocument.removeEventListener('scroll', gesture.clear, true);
  };
}
