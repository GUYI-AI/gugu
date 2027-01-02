/** The conversation that owns the tab; chat identifiers never grant task-browser access. */
export type AnnotationConversation = { kind: 'chat'; chatId: string } | { kind: 'session'; sessionId: string };

export function isAnnotationConversation(value: unknown): value is AnnotationConversation {
  if (!value || typeof value !== 'object') return false;
  const at = value as Partial<AnnotationConversation> & { chatId?: unknown; sessionId?: unknown };
  const id = at.kind === 'chat' ? at.chatId : at.kind === 'session' ? at.sessionId : undefined;
  return typeof id === 'string' && !!id.trim();
}

export function annotationConversationKey(at: AnnotationConversation): string {
  if (!isAnnotationConversation(at)) throw new Error('The annotation has no conversation');
  return at.kind === 'chat' ? `chat:${at.chatId}` : `session:${at.sessionId}`;
}

/** Coordinates normalized to the picture the person selected, independent of zoom or screen density. */
export type BrowserAnnotationQuery = { x: number; y: number; width: number; height: number; measure?: boolean };
export type AnnotationBox = { x: number; y: number; width: number; height: number };
export type BrowserAnnotationTarget = {
  url: string;
  /** A reload at the same URL can replace all the text at the captured positions. */
  documentTime?: number;
  /** Local positioning evidence only, separate from the element named in the prompt. */
  hitPath?: string;
  selector: string | null;
  targetPath: string | null;
  elementTag?: string;
  rect: AnnotationBox;
  /** Visible text fragments in viewport CSS pixels. Never part of the prompt. */
  lines?: AnnotationBox[];
  viewport: { width: number; height: number; scrollX: number; scrollY: number };
  text: string;
};
export type BrowserAnnotationInspection = { target: BrowserAnnotationTarget; screenshot?: string };

export function isBrowserAnnotationQuery(value: unknown): value is BrowserAnnotationQuery {
  if (!value || typeof value !== 'object') return false;
  const query = value as BrowserAnnotationQuery;
  return [query.x, query.y, query.width, query.height].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
    && query.x + query.width <= 1.001 && query.y + query.height <= 1.001;
}

/** Runs in the selected page. It reads DOM evidence only and never acts on that evidence. */
function inspectTarget(query: BrowserAnnotationQuery, measureText: boolean): BrowserAnnotationTarget {
  const viewport = { width: innerWidth, height: innerHeight, scrollX, scrollY };
  const region = query.width > 0 || query.height > 0;
  let rect = { x: query.x * innerWidth, y: query.y * innerHeight, width: query.width * innerWidth, height: query.height * innerHeight };
  const element = document.elementFromPoint(rect.x, rect.y);
  if (!element) throw new Error('The selected page element is unavailable');
  const parts: string[] = [];
  const names: string[] = [];
  for (let current: Element | null = element; current; current = current.parentElement) {
    names.unshift(current.tagName.toLowerCase() + (current.id ? `#${current.id}` : ''));
    if (current.id) { parts.unshift(`#${CSS.escape(current.id)}`); break; }
    const siblings = current.parentElement ? Array.from(current.parentElement.children).filter(sibling => sibling.tagName === current.tagName) : [current];
    parts.unshift(`${current.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(current) + 1})`);
  }
  if (!region) {
    const box = element.getBoundingClientRect();
    rect = { x: box.x, y: box.y, width: box.width, height: box.height };
  }
  // A region has no selector. Compare what was under it, including the scroll of ancestors
  // above an id boundary: two different rows may be blank or have identical words.
  function pathAt(x: number, y: number) {
    const trail: (string | number)[] = [];
    for (let hit = document.elementFromPoint(x, y); hit; hit = hit.parentElement) {
      const parent = hit.parentElement;
      trail.push(hit.localName, hit.id, parent ? Array.prototype.indexOf.call(parent.children, hit) : 0, hit.scrollLeft, hit.scrollTop);
    }
    return trail;
  }
  function hits() {
    const x = query.x * innerWidth, y = query.y * innerHeight;
    const points = [pathAt(x, y)];
    if (region) {
      for (const dx of [0.1, 0.5, 0.9]) {
        for (const dy of [0.1, 0.5, 0.9]) points.push(pathAt(x + rect.width * dx, y + rect.height * dy));
      }
    }
    return JSON.stringify(points);
  }
  const selected: string[] = [], lines: AnnotationBox[] = [];
  // Keep hover a single hit-test. For a capture use text runs rather than underlining a whole block's padding.
  if (region || measureText) measure(region ? document.body : element);
  function measure(root: Element) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!node.textContent?.trim() || !parent || parent.closest('script, style, noscript') || !parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      range.selectNodeContents(node);
      let found = false;
      for (const box of range.getClientRects()) {
        const x = Math.max(0, rect.x, box.left), y = Math.max(0, rect.y, box.top);
        const width = Math.min(innerWidth, rect.x + rect.width, box.right) - x;
        const height = Math.min(innerHeight, rect.y + rect.height, box.bottom) - y;
        if (width <= 0 || height <= 0) continue;
        found = true;
        if (measureText && lines.length < 256) lines.push({ x, y, width, height });
      }
      if (region && found) selected.push(node.textContent);
    }
  }
  const text = region ? selected.join('\n') : (element as HTMLElement).innerText ?? element.textContent ?? '';
  return { url: location.href, documentTime: performance.timeOrigin, selector: region ? null : parts.join(' > '), targetPath: region ? null : names.join(' > '), ...(!region ? { elementTag: element.localName } : {}), rect, viewport, text, ...(measureText ? { hitPath: hits() } : {}), ...(lines.length ? { lines } : {}) };
}

export function browserAnnotationScript(query: BrowserAnnotationQuery, capture = false): string {
  if (!isBrowserAnnotationQuery(query)) throw new Error('Invalid page selection');
  return `(${inspectTarget.toString()})(${JSON.stringify(query)}, ${capture === true || query.measure === true})`;
}
