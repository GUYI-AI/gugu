/**
 * @@@open-layer - A layer that closes on a press outside it has to hear that press, and a window drag region takes it at
 * the OS: the page gets no pointer event. So while such a layer is up, it holds the drag regions of its own document off
 * (apps/desktop/src/styles/tokens.css @@@open-layer-no-drag reads these attributes).
 *  - 'window': no scrim (popover, menu, selection bar): nothing in the window drags.
 *  - 'scrim': a dimmed layer laid under the window's title bar row: that row still moves the window, nothing below does.
 */
export type LayerReach = 'window' | 'scrim';

const ATTRIBUTE: Record<LayerReach, string> = { window: 'data-layer-open', scrim: 'data-scrim-open' };
const held = new WeakMap<Document, Record<LayerReach, number>>();

/** Holds the drag regions off until the returned release is called, once. */
export function holdOpenLayer(doc: Document, reach: LayerReach): () => void {
  const count = held.get(doc) ?? { window: 0, scrim: 0 };
  held.set(doc, count);
  if (count[reach]++ === 0) doc.documentElement.setAttribute(ATTRIBUTE[reach], '');
  return () => { if (--count[reach] === 0) doc.documentElement.removeAttribute(ATTRIBUTE[reach]); };
}

/**
 * For a floating layer outside the UI kits: closes it on a press that is not `inside`, the window held still meanwhile.
 * Returns the undo for when the layer goes away.
 */
export function closeOnOutsidePress(doc: Document, inside: (event: PointerEvent) => boolean, close: () => void): () => void {
  const release = holdOpenLayer(doc, 'window');
  const press = (event: PointerEvent) => { if (!inside(event)) close(); };
  doc.addEventListener('pointerdown', press, true);
  return () => { doc.removeEventListener('pointerdown', press, true); release(); };
}
