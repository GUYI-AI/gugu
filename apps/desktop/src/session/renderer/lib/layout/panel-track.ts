import { playSpring } from './panel-clock';

/**
 * @@@panel-track — the one place a panel's size moves on screen. A track is a row (or column) of slots before a `fill`
 * that takes the rest; callers say where slots go (`to` moves there, `jump` is there at once) and never animate.
 *
 *  · The layout is the state. A slot's size is its box's size: `jump` writes it, `to` writes it and has the platform
 *    move the box there (an animation of the size itself, ❌ a transform over a layout that already landed), so every
 *    frame is laid out at the size it is drawn at and what is beside a moving panel re-lays out with it. Nothing here
 *    keeps where a box is drawn: who needs it is told from the move's two ends. A move's own state is how far the
 *    spring has come, stepped in frames (@@@frame-clock) and handed to the platform's animations as their time, and
 *    the held boxes still at nothing that its first frame brings into the window.
 *  · A slot or the fill going to or from nothing keeps its content at its open size, on the edge that moves (a slot's
 *    far edge, the fill's near edge), as a sheet pulled out, fading behind a soft edge (owner 11-21). At nothing the
 *    content stays laid out at that size — the one thing the layout would not otherwise remember — out of the window
 *    and inert.
 *  · Between two open sizes content is its drawn size in every frame; one that does not reflow keeps the wider until it
 *    lands.
 *  · At rest beside slots the fill's content holds its size, as a slot's box does. A track that got shorter clips it
 *    until it is placed again (a ResizeObserver: after the layout), ❌ content laid out at what the slots' old sizes leave:
 *    a sliver no frame draws, which what reads a box then keeps (an App page folded away 17px wide). A fill alone follows
 *    its box: nothing is written on it as it resizes.
 */

/**
 * What a row's box will rest at through a move — its content's resting size, and how much wider that is than where it
 * last rested (a move turned round part-way has not rested) — and the event the box fires (a microtask on) as that is
 * set or cleared. ❌ An attribute on the box: it restyles all that is in it (a `:has()` above), in the task that starts
 * the move. `onPanelRest` calls back now and as it fires for a box around an element, as the boxes are then: a placed
 * surface (place-in.tsx) changes boxes without a render, so ❌ the boxes found when subscribing.
 */
const PANEL_REST = 'panelrest';
export const panelRest = new WeakMap<Element, { rest: number; grow: number } | undefined>();
export function onPanelRest(element: Element, listener: () => void): () => void {
  const root = element.ownerDocument;
  const heard = (event: Event) => { if ((event.composedPath()[0] as Node).contains(element)) listener(); };
  root.addEventListener(PANEL_REST, heard, true); listener();
  return () => root.removeEventListener(PANEL_REST, heard, true);
}
/** A size this close to nothing is nothing. */
export const PANEL_LANDED_PX = 0.5;
/** A fading slot's soft edge: transparent at its drawn edge, opaque this far in. */
const PANEL_SOFT_EDGE_PX = 24;
const softEdge = (toward: string) => `linear-gradient(to ${toward}, transparent 0, black ${PANEL_SOFT_EDGE_PX}px)`;
/** The edge that moves: a slot's far end, the fill's near end. */
const SOFT_EDGE = {
  x: { slot: softEdge('left'), fill: softEdge('right') },
  y: { slot: softEdge('top'), fill: softEdge('bottom') },
};

/**
 * Where a box at nothing is drawn: out of any window, at its own size (inert does not take back the app-region rects
 * its content hands the window). ❌ visibility (restyles the whole subtree), ❌ scale(0) (a measure reads nothing).
 */
const OUT_OF_WINDOW = 'translate(-100000px, -100000px)';

/** A move as the platform's animation, linear over a nominal time: the spring's progress is set as its time. */
export const MOVE = { duration: 1000, fill: 'both' } as const;

export const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

/** Where a slot goes: the size it takes on screen. */
export interface SlotTarget {
  size: number;
  /** The size its content is laid out at, whatever the slot's (default: the slot's; at nothing, its open size). */
  content?: number;
  /** Between two open sizes, content laid out at the drawn size every frame (default: the wider, until it lands). */
  reflows?: boolean;
}

interface PanelSlotNodes {
  /** In the flow, laid out at its drawn size; through a move `panelRest` has the size its content will rest at. */
  place: HTMLElement;
  /** Fills `place` and clips the content (overflow clip, ❌ hidden: focus coming into a hidden box scrolls it). */
  window: HTMLElement;
  /** The content, laid out at the slot's content size. */
  content: HTMLElement;
}

// what moves with a slot through a move, as animations on the move's clock: made when it starts, gone when it lands
type SlotRider = (from: number, to: number, content: number) => Animation[];
interface Slot {
  id: string;
  // to or from nothing: slid out with its edge and faded (default), or held where it is laid out and clipped by its
  // drawn edge — the track does not fade that one, what fades with it rides it (`ride`)
  exit: 'slide' | 'clip';
  riders: SlotRider[];
  nodes: PanelSlotNodes | null;
  /** What the caller last said: written when the nodes come, and what the next `to` is compared with. */
  target: SlotTarget;
}

/** Slots (in order) and a fill, attached by PanelSlot. */
export class PanelTrack {
  private readonly slots: Slot[];
  private fill: PanelSlotNodes | HTMLElement | null = null;
  /** The move under way: the platform's animations of it, and the clock that steps them. */
  private move: Animation[] = [];
  private clock: { stop(): void } | null = null;
  // where each slot was drawn as the move under way began, and how far that move has come
  private starts = new Map<string, number>(); private progress = 0;
  private readonly landings = new Set<() => void>();
  /**
   * The edges between its slots are lines (TrackCut's two cards meet at the divider): a page coming or going slides in
   * and out with its edge, opaque. ❌ a soft edge (what is under the cards shows as a band beside the line), ❌ a fade of
   * the whole page (the card is see-through while it comes, the window's surface tints it).
   */
  hardEdges = false;
  // the windows that are sheets in the move under way: one turned round part-way is still a sheet
  private readonly sheets = new WeakSet<HTMLElement>();

  /**
   * `axis`: a row (x, widths) or a column (y, heights). `extent`: the track's length as its owner measures it: the fill
   * has this less the slots, so placing writes and never reads the layout back.
   */
  constructor(
    slots: readonly { id: string; at: SlotTarget; exit?: Slot['exit'] }[],
    private readonly axis: 'x' | 'y' = 'x',
    private extent = 0
  ) {
    this.slots = slots.map(({ id, at, exit = 'slide' }) => ({ id, exit, riders: [], nodes: null, target: at }));
  }

  measure(extent: number): void { this.extent = extent; }

  attach(id: string, nodes: PanelSlotNodes | null): void {
    const slot = this.slot(id);
    slot.nodes = nodes;
    if (nodes && !this.moving) this.rest(nodes, slot.target, 'slot', this.extent);
  }

  /** The fill in its three boxes (PanelSlot), or one box the flow lays out: told the size it rests at, never sized. */
  attachFill(fill: PanelSlotNodes | HTMLElement | null): void {
    this.fill = fill;
    if (!this.moving) this.restFill();
  }

  /** Whether a move is under way. */
  get moving(): boolean { return this.move.length > 0; }

  /**
   * Where a slot is drawn now (px): at rest where it was put, through a move as far between its two ends as the move
   * has come (❌ a read of the layout: asked right after a write it lays the page out again).
   */
  drawn(id: string): number {
    const slot = this.slot(id);
    const start = this.starts.get(id)!;
    return this.moving ? start + (slot.target.size - start) * clamp01(this.progress) : slot.target.size;
  }

  /** The size a slot's content is laid out at now (px). */
  content(id: string): number {
    const { nodes, target } = this.slot(id);
    const held = nodes ? heldPx(nodes.content, this.sides[0]) : 0;
    return held || (this.moving ? this.drawn(id) : (target.content ?? target.size));
  }

  /**
   * `rider`'s animations go with every move of this slot from here on — the one under way too, from where it is (what
   * mounts as a move starts rides it).
   */
  ride(id: string, rider: SlotRider): () => void {
    const { riders, nodes, target } = this.slot(id);
    riders.push(rider);
    if (this.moving && nodes) {
      const content = heldPx(nodes.content, this.sides[0]) || target.size;
      for (const animation of rider(this.starts.get(id) ?? target.size, target.size, content)) {
        animation.pause();
        animation.currentTime = this.move[0].currentTime;
        this.move.push(animation);
      }
    }
    return () => void riders.splice(riders.indexOf(rider), 1);
  }

  /** Called when a move ends: it landed, or a jump took it over. */
  onLanded(listener: () => void): () => void {
    this.landings.add(listener);
    return () => this.landings.delete(listener);
  }

  /** Puts the slots there now (a drag, a resize, a place without motion). */
  jump(targets: Readonly<Record<string, SlotTarget>>, landing = this.moving): void {
    this.stop();
    for (const slot of this.slots) {
      const open = slot.target.size || this.extent;
      slot.target = targets[slot.id] ?? slot.target;
      if (slot.nodes) this.rest(slot.nodes, slot.target, 'slot', open);
    }
    this.restFill();
    if (landing) for (const listener of this.landings) listener();
  }

  private restFill(): void {
    const fill = this.fillBox();
    if (fill) this.rest(fill, { size: this.left((slot) => slot.target.size) }, 'fill', this.extent);
    else if (this.fill) this.mark(this.fillPlace());
  }

  private fillBox(): PanelSlotNodes | null {
    return this.fill && 'place' in this.fill && this.extent > 0 ? this.fill : null;
  }

  private fillPlace(): HTMLElement {
    return 'place' in this.fill! ? this.fill.place : this.fill!;
  }

  private left(size: (slot: Slot) => number): number {
    return Math.max(0, this.extent - this.slots.reduce((sum, slot) => sum + size(slot), 0));
  }

  /** Moves the slots there from where they are drawn now (a move under way is taken over). */
  to(targets: Readonly<Record<string, SlotTarget>>): void {
    // Reduced motion is the track's to honour, ❌ each caller's.
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return this.jump(targets, true);
    if (this.slots.every((slot) => !targets[slot.id] || same(slot.target, targets[slot.id]))) return;
    const [size] = this.sides;
    // Where each is drawn now: mid-move measured, at rest where it was put.
    const from = new Map(this.slots.map((slot) => [slot.id, this.drawn(slot.id)]));
    const fillFrom = this.left((slot) => from.get(slot.id)!);
    this.stop();
    this.starts = from; this.progress = 0;
    const move: Animation[] = [];
    // held boxes at nothing as the move starts: out of the window until its first frame draws them
    const appearing: HTMLElement[] = [];
    let distance = 0;
    for (const slot of this.slots) {
      slot.target = targets[slot.id] ?? slot.target;
      const nodes = slot.nodes;
      const start = from.get(slot.id)!;
      const end = slot.target.size;
      distance = Math.max(distance, Math.abs(start - end));
      if (!nodes) continue;
      this.sheet(nodes, start, slot.target, slot.exit === 'clip' ? 'held' : 'slot', move, appearing);
      const content = heldPx(nodes.content, size) || Math.max(start, end);
      for (const rider of slot.riders) move.push(...rider(start, end, content));
      nodes.place.style[size] = `${end}px`;
      if (Math.abs(start - end) >= PANEL_LANDED_PX) {
        move.push(nodes.place.animate({ [size]: [`${start}px`, `${end}px`] }, MOVE));
      }
    }
    // The fill takes what the slots leave; in the flow, it needs no size of its own.
    const fill = this.fillBox();
    const fillTo = this.left((slot) => slot.target.size);
    if (fill) this.sheet(fill, fillFrom, { size: fillTo, reflows: true }, 'fill', move, appearing);
    else if (this.fill && this.extent > 0) this.mark(this.fillPlace(), fillTo, fillFrom);
    if (move.length === 0) return this.jump(targets, true); // nothing to move on screen: it has landed all the same
    for (const animation of move) animation.pause();
    this.move = move;
    this.clock = playSpring((progress) => {
      // There when every edge is within half a pixel: the spring's sub-pixel tail would hold the landing layout back.
      if (Math.abs(progress - 1) * distance < PANEL_LANDED_PX) return this.jump({});
      this.progress = progress;
      for (const window of appearing.splice(0)) { window.style.transform = ''; window.inert = false; }
      for (const animation of move) animation.currentTime = progress * MOVE.duration;
    }, () => { if (this.move === move) this.jump({}); });
  }

  stop(): void {
    const move = this.move;
    this.move = [];
    this.clock?.stop();
    this.clock = null;
    for (const animation of move) animation.cancel();
  }

  /**
   * A box for the length of a move from `start` to `target`. To or from nothing it is a sheet: its content at its open
   * size on the edge that moves, the window fading with the share of it that is drawn.
   */
  private sheet(
    nodes: PanelSlotNodes, start: number, target: SlotTarget, role: 'slot' | 'held' | 'fill', move: Animation[],
    appearing: HTMLElement[]
  ): void {
    const [size, near, far] = this.sides;
    const end = target.size;
    // or turned round part-way: still a sheet
    const faded = Math.min(start, end) < PANEL_LANDED_PX || this.sheets.has(nodes.window);
    const now = heldPx(nodes.content, size) || start;
    // A sheet is its open size (opening: where it goes; closing: what it is). Else it reflows, or keeps the wider end.
    const held = faded
      ? (target.content ?? (end >= PANEL_LANDED_PX ? end : now))
      : target.reflows && target.content === undefined
        ? null
        : Math.max(now, target.content ?? end);
    nodes.content.style[size] = held === null ? '100%' : `${held}px`;
    const rest = faded ? held! : (target.content ?? end);
    this.mark(nodes.place, rest, held ?? start);
    nodes.content.style[near] = faded && role === 'slot' ? 'auto' : '';
    nodes.content.style[far] = faded && role === 'slot' ? '0' : '';
    if (faded && role !== 'held') this.sheets.add(nodes.window);
    else this.sheets.delete(nodes.window);
    nodes.window.style.maskImage = faded && role !== 'held' && !this.hardEdges ? SOFT_EDGE[this.axis][role] : '';
    // A held box's content was there before the move: un-inerting it restyles all of it, so it waits for the frame that
    // first draws it (❌ the click's task). What else comes into the window at once: what mounts with the move may take
    // focus as it does (a page's address bar).
    if (role === 'held' && start < PANEL_LANDED_PX) appearing.push(nodes.window);
    else { nodes.window.style.transform = ''; nodes.window.inert = false; }
    if (faded && held && role !== 'held' && !this.hardEdges) {
      move.push(nodes.window.animate({ opacity: [clamp01(start / held), clamp01(end / held)] }, MOVE));
    }
  }

  /** A box at rest at `target`. */
  private rest(nodes: PanelSlotNodes, target: SlotTarget, role: 'slot' | 'fill', open: number): void {
    const [size, near, far] = this.sides;
    const gone = target.size < PANEL_LANDED_PX;
    // at nothing: the size it was open at
    const kept = gone && target.content === undefined ? heldPx(nodes.content, size) || open : 0;
    if (role === 'slot') nodes.place.style[size] = `${target.size}px`;
    this.mark(nodes.place);
    if (target.content !== undefined) nodes.content.style[size] = `${target.content}px`;
    else if (!gone) nodes.content.style[size] = role === 'slot' ? '100%' : this.slots.length ? `${target.size}px` : '';
    else if (kept > 0) nodes.content.style[size] = `${kept}px`;
    nodes.content.style[near] = nodes.content.style[far] = '';
    nodes.window.style.maskImage = '';
    this.sheets.delete(nodes.window);
    nodes.window.style.transform = gone ? OUT_OF_WINDOW : '';
    nodes.window.inert = gone;
  }

  // a row's only: what is decided from a width is decided once (pane-dimension-provider, the chat strip)
  private mark(place: HTMLElement, rest?: number, now = 0): void {
    const was = panelRest.get(place);
    const grow = rest === undefined ? undefined : rest - (was ? was.rest - was.grow : now);
    if (this.axis !== 'x' || (was?.rest === rest && was?.grow === grow)) return;
    panelRest.set(place, rest === undefined ? undefined : { rest, grow: grow! });
    queueMicrotask(() => place.dispatchEvent(new Event(PANEL_REST, { composed: true })));
  }
  private get sides() {
    return this.axis === 'x' ? (['width', 'left', 'right'] as const) : (['height', 'top', 'bottom'] as const);
  }

  private slot(id: string): Slot {
    const slot = this.slots.find((entry) => entry.id === id);
    if (!slot) throw new Error(`panel track has no slot ${id}`);
    return slot;
  }
}

/** The size a content box is held at by its own style (0: it follows its box). */
function heldPx(content: HTMLElement, size: 'width' | 'height'): number {
  return content.style[size].endsWith('px') ? parseFloat(content.style[size]) : 0;
}

function same(a: SlotTarget, b: SlotTarget): boolean {
  return a.size === b.size && a.content === b.content && (a.reflows ?? false) === (b.reflows ?? false);
}
