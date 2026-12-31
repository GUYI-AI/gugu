/**
 * @@@row-transitions - one transition for every change of the row list, whoever made it.
 *
 * The height tween runs when a reader flips a fold: the rows stay in the list and their heights change. A live event
 * changes the list itself — a row appears, leaves, changes its key, or is taken into a closed exchange — and those
 * landed in their final place in one frame. This module watches the outcome instead of the cause: where the last frame
 * painted the rows, and where this one puts them. Staying rows glide, new rows fade
 * in, leaving rows fade out from a copy. Only `translate` and `opacity` are animated, so nothing is laid out again and
 * the virtualizer and scroll intent are not involved.
 *
 * Nothing plays for a first load, a model swap, an older page, a settled history update, or scrolling: the list did not
 * change under a live turn, or no drawn row survived it, or the row is above everything that was on screen.
 */
import type { RenderUnit } from '@session-chat/core/units';
import { collapseAnimationDefaults } from './create-height-tween';
import { defaultReducedMotion } from './tween-defaults';

/** The curve of `easeOutCubic`, which the height tween uses. */
const EASING = 'cubic-bezier(0.215, 0.61, 0.355, 1)';

const LOOKUP = /^(id|data-(index|item-id|row-kind|collapse-id|msg-id|message-.*|folded-read-ids|agent-conversation-message|agent-activity|user-card|gg-copy|conversation-.*|rv-.*|testid))$/;

export type RowList = {
  /** The conversation on screen; a different one is not a change of this one. */
  model: object;
  /** Index of the settled rows by unit id. A new object exactly when the settled rows changed. */
  settled: ReadonlyMap<string, number>;
  settledUnits: readonly RenderUnit[];
  /** The rows of the running turn. */
  live: readonly RenderUnit[];
  /** A row behind a closed fold takes no height. */
  folded: (unit: RenderUnit) => boolean;
};

/** A row as a frame painted it. The nodes stay intact after the list drops them, so a copy can be taken then. */
type Painted = { element: HTMLElement; top: number; height: number; content: Element | null; style: string; clip: string };

export type RowTransitions = {
  /** Call at the end of every frame, once the rows are placed and the scroll position is projected. */
  frame(list: RowList): void;
};

export function createRowTransitions(host: {
  rows: ReadonlyMap<string, HTMLElement>;
  canvas: () => HTMLElement | undefined;
  viewport: () => HTMLElement | undefined;
  shown: () => boolean;
}): RowTransitions {
  let model: object | undefined, settled: RowList['settled'] | undefined, liveKey = '', live: ReadonlySet<string> = new Set();
  let painted = new Map<string, Painted>();

  const paint = (): void => {
    const next = new Map<string, Painted>();
    for (const [id, element] of host.rows) {
      const rect = element.getBoundingClientRect();
      if (!rect.height) continue;
      // A closing fold unmounts what the row drew, so hold on to it and to the styles that showed it.
      const content = element.firstElementChild?.firstElementChild ?? null;
      next.set(id, { element, top: rect.top, height: rect.height, content,
        style: content?.getAttribute('style') ?? '', clip: content?.firstElementChild?.getAttribute('style') ?? '' });
    }
    painted = next;
  };

  const frame = (list: RowList): void => {
    if (!host.shown()) { painted = new Map(); model = undefined; return; }
    // The running turn is short, and a streamed token changes neither its ids nor the settled rows.
    const key = list.live.map(unit => `${unit.id}${list.folded(unit) ? '-' : ''}`).join('\n');
    const changed = model === list.model && (settled !== list.settled || liveKey !== key);
    const wasSettled = settled, wasLive = live;
    model = list.model; settled = list.settled; liveKey = key;
    if (changed || wasSettled !== list.settled) live = new Set(list.live.map(unit => unit.id));
    const known = (id: string) => wasSettled!.has(id) || wasLive.has(id);
    // Settled history that changes with no turn running, or grows at its top, is a load and not an event.
    const loaded = !(wasLive.size || list.live.length)
      || (wasSettled !== list.settled && !!wasSettled?.size && !!list.settledUnits[0] && !known(list.settledUnits[0].id));
    if (changed && !loaded && !defaultReducedMotion()) play(painted, known);
    paint();
  };

  const play = (before: ReadonlyMap<string, Painted>, known: (id: string) => boolean): void => {
    const canvas = host.canvas(), viewport = host.viewport();
    if (!canvas || !viewport) return;
    const limit = viewport.clientHeight;
    const after = [...host.rows]
      .map(([id, element]) => ({ id, element, rect: element.getBoundingClientRect() }))
      .filter(row => row.rect.height)
      .sort((a, b) => a.rect.top - b.rect.top);
    const stayed = after.filter(row => before.has(row.id));
    // No drawn row survived: the conversation was replaced, not changed.
    if (!stayed.length) return;

    const timing: KeyframeAnimationOptions = { duration: collapseAnimationDefaults.durationMs, easing: EASING };
    let shift = 0;
    let seenStaying = false;
    for (const { id, element, rect } of after) {
      const old = before.get(id);
      if (old) { shift = old.top - rect.top; seenStaying = true; }
      // New to the conversation, and not above everything that was there (an older page).
      else if (!known(id)) {
        if (seenStaying) element.animate([{ opacity: 0 }, { opacity: 1 }], timing);
        continue;
      }
      // A row that was off screen moves with the row above it.
      if (Math.abs(shift) >= 1 && Math.abs(shift) <= limit) {
        element.animate([{ translate: `0 ${shift}px` }, { translate: '0 0' }], timing);
      }
    }

    const origin = canvas.getBoundingClientRect().top;
    const drawn = new Set(after.map(row => row.id));
    for (const [id, old] of before) {
      if (drawn.has(id)) continue;
      const copy = copyOf(old);
      copy.style.transform = `translateY(${old.top - origin}px)`;
      canvas.appendChild(copy);
      const fade = copy.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: 'forwards' });
      fade.onfinish = fade.oncancel = () => copy.remove();
    }
  };

  return { frame };
}

/** A picture of a leaving row: no reader, find, selection or row lookup may take it for a row. */
function copyOf({ element, content, style, clip }: Painted): HTMLElement {
  const copy = element.cloneNode(true) as HTMLElement;
  const root = copy.firstElementChild;
  if (content && root && content.parentElement !== element.firstElementChild) {
    const drawing = content.cloneNode(true) as Element;
    drawing.setAttribute('style', style);
    drawing.firstElementChild?.setAttribute('style', clip);
    root.replaceChildren(drawing);
  }
  for (const node of [copy, ...copy.querySelectorAll<HTMLElement>('*')]) {
    // Styles read other data attributes, so only the ones something looks a row up by are removed.
    for (const name of node.getAttributeNames()) if (LOOKUP.test(name)) node.removeAttribute(name);
  }
  copy.setAttribute('data-row-leaving', '');
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  copy.style.pointerEvents = 'none';
  copy.style.userSelect = 'none';
  return copy;
}
