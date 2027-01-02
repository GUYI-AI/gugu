/** Register each live range under its own document and treatment, removing only this range on unmount. */
export function markSelection(range: Range, name: string): () => void {
  const view = range.startContainer.ownerDocument!.defaultView!;
  const marks = view.CSS.highlights.get(name) ?? new view.Highlight();
  marks.add(range);
  view.CSS.highlights.set(name, marks);
  return () => { marks.delete(range); if (!marks.size) view.CSS.highlights.delete(name); };
}

export type QuoteAnchor = { itemId: string; start: number; raw: string };
export type Passage = Readonly<{ id: string; sender: string; text: string; number?: number; anchor?: QuoteAnchor }>;

export function samePassage(a?: QuoteAnchor, b?: QuoteAnchor) {
  return !!a && !!b && a.itemId === b.itemId && a.start === b.start && a.raw === b.raw;
}

/** DOM text offsets survive row recycling, including two equal phrases in the same message.
 * Range.toString counts text nodes only; the words sent to the agent retain the browser selection's line breaks. */
export function quoteAnchor(root: HTMLElement, itemId: string, at: Range): QuoteAnchor {
  const prefix = root.ownerDocument.createRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(at.startContainer, at.startOffset);
  return { itemId, start: prefix.toString().length, raw: at.toString() };
}

// A range across whole paragraphs also returns the boxes of the paragraphs themselves. Only the
// text fragments occupy the gaps above the words where a badge can sit.
function measureText(root: HTMLElement) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segment = doc.createRange(), ink: DOMRect[] = [];
  const runs: { text: Text; offset: number }[] = [];
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (!text.length) continue;
    segment.selectNodeContents(text);
    ink.push(...segment.getClientRects());
    runs.push({ text, offset });
    offset += text.length;
  }
  return { ink, exactRange({ start, raw }: QuoteAnchor) {
    if (!raw) return null;
    const end = start + raw.length;
    const first = runs.find(run => run.offset + run.text.length > start);
    const last = runs.find(run => run.offset + run.text.length >= end);
    if (!first || !last) return null;
    const range = doc.createRange();
    range.setStart(first.text, start - first.offset);
    range.setEnd(last.text, end - last.offset);
    return range.toString() === raw ? range : null;
  } };
}

function show(button: HTMLElement) {
  button.focus({ preventScroll: true });
  button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function revealQuote(button: HTMLButtonElement, id: string, revealMessage: () => void) {
  const badge = button.ownerDocument.getElementById('quote-mark-' + id);
  if (badge) show(badge);
  else {
    // A virtual row may not exist yet. Only finish the jump if the user is still on the requesting chip.
    button.dataset.seeking = 'true';
    button.addEventListener('blur', () => { delete button.dataset.seeking; }, { once: true });
    button.focus({ preventScroll: true });
    revealMessage();
  }
}

type Spot = { x: number; y: number };
const diameter = 16;

/** Put the number above the last word when there is space. On dense lines use the bubble margin instead of covering letters. */
function position(end: DOMRect, bounds: DOMRect, bubble: DOMRect, ink: DOMRect[], placed: Spot[]) {
  const busy = (x: number, y: number) => placed.some(p => Math.abs(p.x - x) < diameter + 2 && Math.abs(p.y - y) < diameter + 1);
  let x = end.right + 1, y = end.top - diameter;
  const overlaps = ink.some(r => r.left < x + diameter && r.right > x && r.top < y + diameter - 2 && r.bottom > y + 1);
  const edge = overlaps || busy(x, y) || x + diameter > bounds.right || y < bounds.top - 5;
  if (edge) {
    x = bubble.right + diameter + 2 <= bounds.right ? bubble.right + 2 : Math.max(bounds.left, bubble.left - diameter - 2);
    y = (end.top + end.bottom - diameter) / 2;
    while (busy(x, y)) y += diameter + 1;
  }
  placed.push({ x, y });
  return { edge, x: x - bounds.left, y: y - bounds.top };
}

function paint(root: HTMLElement, bubble: HTMLElement, layer: HTMLElement, items: readonly Passage[], itemId: string) {
  const doc = root.ownerDocument;
  const { ink, exactRange } = measureText(root);
  const bounds = layer.getBoundingClientRect(), card = bubble.getBoundingClientRect();
  const placed: Spot[] = [], clear: (() => void)[] = [];
  items.forEach(({ anchor, id, text, number }, index) => {
    if (anchor?.itemId !== itemId) return;
    const range = exactRange(anchor);
    const end = range && Array.from(range.getClientRects()).filter(r => r.width > 0).at(-1);
    if (!range || !end) return;
    clear.push(markSelection(range, 'gugu-quote-selection'));
    if (end.top >= card.bottom || end.bottom <= card.top) return;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'gg-quote-number gg-quote-mark';
    button.id = 'quote-mark-' + id;
    button.dataset.number = String(number ?? index + 1);
    button.setAttribute('aria-label', button.dataset.number + ' · ' + text);
    const spot = position(end, bounds, card, ink, placed);
    if (spot.edge) button.dataset.edge = '';
    button.style.left = spot.x + 'px';
    button.style.top = spot.y + 'px';
    const chip = () => doc.getElementById('quote-chip-' + id);
    let unfocus: (() => void) | undefined;
    button.onfocus = () => { unfocus = markSelection(range, 'gugu-quote-focus'); };
    button.onblur = () => unfocus?.();
    clear.push(() => unfocus?.());
    button.onclick = event => { event.stopPropagation(); const target = chip(); if (target) show(target); };
    layer.append(button);
    if (chip()?.dataset.seeking && doc.activeElement === chip()) show(button);
  });
  return () => { clear.forEach(remove => remove()); layer.replaceChildren(); };
}

/** Attach the same non-selectable overlay to an IM or a timeline row, only while it holds a draft passage. */
export function watchQuoteMarks(root: HTMLElement, bubble: HTMLElement, row: HTMLElement, items: readonly Passage[], itemId: string) {
  const view = root.ownerDocument.defaultView!;
  const layer = root.ownerDocument.createElement('div');
  layer.className = 'gg-quote-marks';
  row.append(layer);
  let frame = 0, clear: (() => void) | undefined;
  const update = () => {
    view.cancelAnimationFrame(frame);
    frame = view.requestAnimationFrame(() => {
      clear?.();
      clear = paint(root, bubble, layer, items, itemId);
    });
  };
  const size = new view.ResizeObserver(update);
  size.observe(root);
  size.observe(row);
  const content = new view.MutationObserver(update);
  content.observe(root, { childList: true, subtree: true, characterData: true });
  bubble.addEventListener('scroll', update);
  return () => {
    size.disconnect();
    content.disconnect();
    bubble.removeEventListener('scroll', update);
    view.cancelAnimationFrame(frame);
    clear?.();
    layer.remove();
  };
}
