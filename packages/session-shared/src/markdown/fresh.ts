/**
 * Text arriving as it is written (a live reply) fades in a word at a time — ArcMD's answer stream, itself LobeHub
 * Streamdown's char animation. Each new letter is born a pace after the one before it, the pace spreading a paint's
 * letters over the time since the last paint, so the text keeps gliding in. Faded a word at a time, each word born at its
 * first letter's time: a span per letter breaks kerning at its edges, while text is never shaped across a space.
 *
 * The transcript applies it to its painted DOM (session-chat-ui `fadeFreshText`); a React surface, whose DOM React owns,
 * applies it to the tree before it renders (`rehypeFreshWords`). Both draw `.gg-md-fresh` (markdown.css).
 */
import type { Element, ElementContent, Root } from 'hast';

export const FRESH_FADE_MS = 180;
const LETTER_PACE_MS = 18;
const words = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;

/** The text cut into words, each with the spaces and punctuation after it (only the first piece may lack a word). */
export function splitWords(text: string): string[] {
  const pieces = words ? Array.from(words.segment(text), ({ segment, isWordLike }) => ({ segment, isWordLike: !!isWordLike })) : text.split(/(\s+)/).map((segment) => ({ segment, isWordLike: !!segment.trim() }));
  const out: string[] = [];
  for (const { segment, isWordLike } of pieces) {
    if (!segment) continue;
    if (out.length && !isWordLike) out[out.length - 1] += segment;
    else out.push(segment);
  }
  return out;
}

/** The delay of the letter born `born` letters into a paint of `freshCount` letters, `gapMs` after the last paint. */
export function freshDelays(freshCount: number, gapMs: number): (born: number) => number {
  const gap = Math.min(160, Math.max(16, gapMs));
  const pace = Math.min(LETTER_PACE_MS, Math.max(2, gap / Math.max(1, freshCount)));
  return (born) => Math.round(Math.min(born * pace, FRESH_FADE_MS + gap));
}

// Their text is a formula's, a mention's or code's: it is drawn whole, never word by word.
const WHOLE = (node: Element) => {
  const classes = Array.isArray(node.properties.className) ? node.properties.className : [];
  return node.tagName === 'pre' || node.tagName === 'svg' || classes.includes('katex') || classes.includes('gg-md-mention');
};

/**
 * Wraps each word past `from` characters in a `.gg-md-fresh` span, a list item that starts past `from` fades its marker
 * with its first word. `done(count)` receives the tree's character count, the next paint's `from`.
 */
export function rehypeFreshWords(options: { from: number; gapMs: number; done: (count: number) => void }) {
  return (tree: Root) => {
    const texts: { parent: Root | Element; index: number; start: number; item: Element | undefined }[] = [];
    const itemStart = new Map<Element, number>();
    let offset = 0;
    const collect = (parent: Root | Element, item: Element | undefined) => {
      parent.children.forEach((child, index) => {
        if (child.type === 'text') {
          texts.push({ parent, index, start: offset, item });
          if (item && !itemStart.has(item)) itemStart.set(item, offset);
          offset += child.value.length;
        } else if (child.type === 'element' && !WHOLE(child)) collect(child, child.tagName === 'li' ? child : item);
      });
    };
    collect(tree, undefined);
    options.done(offset);
    const fresh = texts.filter(({ parent, index, start }) => start + (parent.children[index] as { value: string }).value.length > options.from);
    const freshCount = fresh.reduce((sum, { parent, index, start }) => sum + (parent.children[index] as { value: string }).value.length - Math.max(0, options.from - start), 0);
    if (!freshCount) return;
    const delayOf = freshDelays(freshCount, options.gapMs);
    const marked = new Set<Element>();
    let born = 0;
    // Back to front, so splicing a text node never moves the index of one still to come.
    const replacements = fresh.map(({ parent, index, start, item }) => {
      const value = (parent.children[index] as { value: string }).value;
      const cut = Math.max(0, options.from - start);
      const out: ElementContent[] = cut ? [{ type: 'text', value: value.slice(0, cut) }] : [];
      const rest = value.slice(cut);
      if (!rest.trim()) {
        born += rest.length;
        out.push({ type: 'text', value: rest });
      } else {
        for (const word of splitWords(rest)) {
          const delay = `--gg-md-fresh-delay:${delayOf(born)}ms`;
          if (item && !marked.has(item) && itemStart.get(item)! >= options.from) {
            marked.add(item);
            item.properties = { ...item.properties, dataFreshMarker: '', style: delay };
          }
          out.push({ type: 'element', tagName: 'span', properties: { className: ['gg-md-fresh'], style: delay }, children: [{ type: 'text', value: word }] });
          born += word.length;
        }
      }
      return { parent, index, out };
    });
    for (const { parent, index, out } of replacements.reverse()) parent.children.splice(index, 1, ...(out as never[]));
  };
}
