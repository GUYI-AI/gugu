/** What the html preview's sandboxed frame last said is selected in it: the words, their box in the frame, `held` while still being made. */
export const htmlSelections = new WeakMap<HTMLIFrameElement, { text: string; rect: Pick<DOMRect, 'x' | 'y' | 'width' | 'height'>; held: boolean }>();
/** Fired at the frame (it bubbles) each time it tells its selection. */
export const HTML_SELECTION_EVENT = 'gugu-html-selection';

/** Match the frame's geometry to the text Electron read at the actual right-click. */
export function htmlSelectionRect(frame: HTMLIFrameElement, text: string): DOMRect | null {
  const pick = htmlSelections.get(frame);
  if (!pick || pick.text !== text) return null;
  const box = frame.getBoundingClientRect();
  const { x, y, width, height } = pick.rect;
  return new DOMRect(box.left + x, box.top + y, width, height);
}
