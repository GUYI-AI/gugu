/** The mounted row's range for the match: the occurrence nearest `expected` non-whitespace characters in. */
export function locateFindRange(row: HTMLElement, query: string, expected: number, excludedClass?: string): Range | null {
  // Lowercase in context like ChatView.find: spaces and neighboring letters decide final sigma (Σ → ς).
  const compact = (value: string) => value.toLowerCase().replace(/\s+/gu, '');
  const needle = compact(query);
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      for (let el = node.parentElement; el && el !== row; el = el.parentElement) {
        if (el.getAttribute('aria-hidden') === 'true' || (!!excludedClass && el.classList.contains(excludedClass))) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let source = '';
  const at: { node: Text; offset: number }[] = [];
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    source += node.data;
    let offset = 0;
    for (const ch of node.data) {
      if (/\S/u.test(ch)) {
        // Every folded UTF-16 unit (including both units of lowercase İ) maps to this source character.
        const width = ch.toLowerCase().length;
        for (let k = 0; k < width; k++) at.push({ node, offset });
      }
      offset += ch.length;
    }
  }
  const text = compact(source);
  let best = -1;
  for (let i = needle ? text.indexOf(needle) : -1; i !== -1; i = text.indexOf(needle, i + 1)) {
    if (best === -1 || Math.abs(i - expected) < Math.abs(best - expected)) best = i;
    if (i > expected) break;
  }
  if (best === -1) return null;
  const first = at[best];
  const last = at[best + needle.length - 1];
  const range = row.ownerDocument.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + String.fromCodePoint(last.node.data.codePointAt(last.offset) ?? 0).length);
  return range;
}

type Highlights = { set(name: string, value: unknown): void; delete(name: string): void };
const painters = new WeakMap<Document, Map<string, object>>();
/** One registry per document and highlight name: only the owner that painted the current match may erase it. */
export function paintFindHighlight(document: Document, owner: object, range: Range | null, name = 'gugu-chat-find'): void {
  const view = document.defaultView as unknown as { CSS?: { highlights?: Highlights }; Highlight?: new (r: Range) => unknown } | null;
  if (!view?.CSS?.highlights || !view.Highlight) return;
  let owners = painters.get(document);
  if (!owners) painters.set(document, (owners = new Map()));
  if (range) {
    owners.set(name, owner);
    view.CSS.highlights.set(name, new view.Highlight(range));
  } else if (owners.get(name) === owner) {
    owners.delete(name);
    view.CSS.highlights.delete(name);
  }
}
