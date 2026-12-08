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
 * Wraps each word past `from` characters in a `.gg-md-fresh` span; a list item that starts past `from` fades its marker
 * with its first word. `done(count)` receives the tree's character count, the next paint's `from`.
 */
export function rehypeFreshWords({ from, gapMs, done }: { from: number; gapMs: number; done: (count: number) => void }) {
  return (tree: Root) => {
    const count = (node: Root | Element): number =>
      node.children.reduce((sum, child) => sum + (child.type === 'text' ? child.value.length : child.type === 'element' && !WHOLE(child) ? count(child) : 0), 0);
    const total = count(tree);
    done(total);
    if (total <= from) return;
    const delayOf = freshDelays(total - from, gapMs);
    let offset = 0;
    const walk = (parent: Root | Element, item: { node: Element; start: number } | undefined) => {
      parent.children = parent.children.flatMap((child): ElementContent[] => {
        if (child.type === 'element' && !WHOLE(child)) walk(child, child.tagName === 'li' ? { node: child, start: offset } : item);
        if (child.type !== 'text') return [child as ElementContent];
        const start = offset;
        offset += child.value.length;
        const cut = Math.max(0, from - start);
        if (cut >= child.value.length) return [child];
        const out: ElementContent[] = cut ? [{ type: 'text', value: child.value.slice(0, cut) }] : [];
        let born = start + cut - from;
        for (const word of splitWords(child.value.slice(cut))) {
          const style = `--gg-md-fresh-delay:${delayOf(born)}ms`;
          born += word.length;
          if (!word.trim()) { out.push({ type: 'text', value: word }); continue; }
          if (item && item.start >= from && !('dataFreshMarker' in item.node.properties)) item.node.properties = { ...item.node.properties, dataFreshMarker: '', style };
          out.push({ type: 'element', tagName: 'span', properties: { className: ['gg-md-fresh'], style }, children: [{ type: 'text', value: word }] });
        }
        return out;
      }) as never[];
    };
    walk(tree, undefined);
  };
}
