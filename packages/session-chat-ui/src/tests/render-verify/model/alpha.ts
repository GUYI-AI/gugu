/**
 * α — what the page says it shows, collected from the markers its elements declare (@@@rv-marker), never recomputed.
 * Two collection points with one vocabulary: the row list (state layer: deterministic, cheap, many interleavings) and the
 * DOM (browser layer: what is painted, with boxes). No projection module is imported here.
 */
import type { TranscriptTurn } from '@session-chat/model';
import { saidMarker, type SaidState } from '@session-chat/state/rv-marker';
import { squash } from './evidence';

export type Element = {
  kind: 'said';
  /** The marker's id: a delivery's source ids (comma-separated when one message carries several), else its own. */
  id: string;
  state: SaidState;
  /** Whitespace-free text, for typed words (matched by words) and the content hash. */
  text: string;
  hash: string;
  box?: { top: number; height: number; left: number; width: number };
  /** The height of the list row it sits in (the row reserves room under the card, e.g. a failure line). */
  rowHeight?: number;
  /** DOM only: how many times one part of it is drawn (a head and a body row are two parts of one drawing). */
  drawn?: number;
  parts?: string[];
};

function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
}

/** Row list → elements, in drawn order. */
export function alphaFromTurns(turns: readonly TranscriptTurn[]): Element[] {
  return turns.flatMap((turn) => turn.items.flatMap((item) => {
    if (item.kind !== 'message') return [];
    const marker = saidMarker(item);
    if (!marker) return [];
    const text = squash(item.text);
    return [{ ...marker, text, hash: fnv(text) }];
  }));
}

/** The height of the list row a marked node sits in, when that row draws only it (a batch row of several deliveries
 * is another measure: its height counts its siblings). */
function rowOfOne(node: HTMLElement, id: string): number | undefined {
  const row = node.closest<HTMLElement>('[data-index]');
  if (!row) return undefined;
  const ids = new Set([...row.querySelectorAll<HTMLElement>('[data-rv-kind]')].map((n) => n.dataset.rvId));
  return ids.size === 1 && ids.has(id) ? row.getBoundingClientRect().height : undefined;
}

/** DOM → elements, in document order; one element drawn in several parts is one element, its box the union. */
export function alphaFromDom(host: HTMLElement): Element[] {
  const byId = new Map<string, Element>();
  for (const node of host.querySelectorAll<HTMLElement>('[data-rv-kind]')) {
    const id = node.dataset.rvId ?? '';
    // The card inside a conversation message carries the same marker: that is one place, not two.
    if (node.parentElement?.closest(`[data-rv-id="${CSS.escape(id)}"]`)) continue;
    const r = node.getBoundingClientRect();
    // The message's own words: its text root, else the card's accessible note (the card adds UI text around them).
    const words = node.querySelector('[data-conversation-text]')?.textContent ?? node.querySelector('[role="note"]')?.getAttribute('aria-label');
    const text = squash(words ?? node.textContent ?? '');
    const known = byId.get(id);
    if (!known) {
      byId.set(id, { kind: 'said', id, state: node.dataset.rvState as SaidState, text, hash: fnv(text), box: { top: r.top, height: r.height, left: r.left, width: r.width }, rowHeight: rowOfOne(node, id), drawn: 1, parts: [node.dataset.conversationPart ?? 'whole'] });
      continue;
    }
    const part = node.dataset.conversationPart ?? 'whole';
    if (known.parts!.includes(part)) known.drawn = (known.drawn ?? 1) + 1;
    known.parts!.push(part);
    const top = Math.min(known.box!.top, r.top), bottom = Math.max(known.box!.top + known.box!.height, r.bottom);
    known.box = { ...known.box!, top, height: bottom - top };
  }
  return [...byId.values()];
}
