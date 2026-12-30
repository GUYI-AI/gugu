import { makeAutoObservable, observable } from 'mobx';
import type { ViewId, WrapParams } from '@renderer/app/view-registry';

const MAX_STACK_SIZE = 50;

export type HistoryEntry =
  /** `place`: where inside the view (view-registry `placeParams`); visits to different places are different steps. */
  | { kind: 'view'; viewId: ViewId; params: WrapParams<ViewId>; place?: string }
  /** A visit to a session, at the tab it showed; no `tabId` while the session has not shown one yet. */
  | { kind: 'tab'; projectId: string; sessionId: string; tabId?: string };

function entriesEqual(a: HistoryEntry, b: HistoryEntry): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'view' && b.kind === 'view') {
    if (a.viewId !== b.viewId || a.place !== b.place) return false;
    return true;
  }
  if (a.kind === 'tab' && b.kind === 'tab') {
    return a.tabId === b.tabId && a.sessionId === b.sessionId;
  }
  return false;
}

/** Collapses adjacent identical entries that appear after a prune. */
function flatten(entries: HistoryEntry[]): HistoryEntry[] {
  return entries.filter((e, i) => i === 0 || !entriesEqual(e, entries[i - 1]!));
}

/** The same place, also when one of two visits to a session has not heard which tab it shows. */
function samePlace(a: HistoryEntry, b: HistoryEntry): boolean {
  return entriesEqual(a, b)
    || (a.kind === 'tab' && b.kind === 'tab' && a.sessionId === b.sessionId && (a.tabId === undefined || b.tabId === undefined));
}

/**
 * Tracks a chronological back/forward navigation stack spanning both
 * view-level and tab-level navigations. The entry at the cursor is where the window is.
 *
 * @@@one-step - What the person does adds one step (`step`), declared where they do it. Everything else that moves the
 * window (focus moved, a block or window closed, the only session archived) is the window following the screen: the step
 * at the cursor follows it (`follow`).
 *
 * - `push()` is a no-op while `back()`/`forward()` are applying an entry,
 *   which prevents reactive observers (e.g. SessionViewStore's tab reaction)
 *   from recording the restoration as a new entry.
 * - `prune()` removes entries for deleted entities and is a hook point for
 *   future entity-cleanup; it is not called in the initial iteration.
 */
export class NavigationHistoryStore {
  /** Observed by reference: every change replaces the array. */
  entries: HistoryEntry[] = [];
  index = -1;

  /** Set to true while back/forward is being applied. Suppresses push(). */
  private navigating = false;
  /** Set while the person's operation runs: it records once, when done. */
  private stepping = false;
  /** The tab each session last showed: a return to a session is a step at that tab. */
  private readonly shownTabs = new Map<string, string>();
  /** Where the window is now (NavigationStore says). */
  location: () => HistoryEntry | undefined = () => undefined;

  constructor() {
    makeAutoObservable(this, {
      entries: observable.ref,
      location: false,
      // Not one action: what the operation sets off has to run while it is still under way.
      step: false,
      canGoBack: true,
      canGoForward: true,
    });
  }

  forgetAccount(): void {
    this.entries = [];
    this.index = -1;
    this.shownTabs.clear();
  }

  /** Only a deliberate visit owns a step. Following system focus and other passive updates don't. */
  get visiting(): boolean {
    return this.stepping || this.navigating;
  }

  get canGoBack(): boolean {
    return this.index > 0;
  }

  get canGoForward(): boolean {
    return this.index < this.entries.length - 1;
  }

  /**
   * The person goes somewhere: one step, however many moves `go` makes. A step inside a step is part of it. The stack
   * starts where they were (a launch lands on a view without going to it). Returns whether a step was added.
   */
  step(go: () => void): boolean {
    if (this.stepping) {
      go();
      return false;
    }
    const from = this.location();
    if (from && this.index < 0) this.push(from);
    this.stepping = true;
    try {
      go();
    } finally {
      this.stepping = false;
    }
    const to = this.location();
    return !!to && this.push(to);
  }

  /** Adds `raw` after the cursor, unless it is the place already there. Returns whether it did. */
  push(raw: HistoryEntry): boolean {
    if (this.navigating || this.stepping) return false;
    const entry = this._atShownTab(raw);
    const current = this.entries[this.index];
    if (current && samePlace(current, entry)) {
      // The visit now has its first tab: the same step.
      if (current.kind === 'tab' && current.tabId === undefined) this._setCurrent(entry);
      return false;
    }

    // The forward steps are dropped; over the size limit, the oldest one too.
    this.entries = [...this.entries.slice(0, this.index + 1), entry].slice(-MAX_STACK_SIZE);
    this.index = this.entries.length - 1;
    return true;
  }

  /**
   * The window moved without the person going anywhere. A step beside the cursor that is this place: the cursor goes to it,
   * so looking around a split loses no step. Else the step at the cursor becomes it (`history.replaceState`). Either way the
   * cursor is where the window is and no two neighbours are one place, so Back and Forward always move.
   * `redirected`: also while applying an entry, whose place turned the window away.
   */
  follow(redirected = false): void {
    const raw = this.location();
    if ((this.navigating && !redirected) || this.stepping || this.index < 0 || !raw) return;
    const here = this._atShownTab(raw);
    const isHere = (at: number) => !!this.entries[at] && samePlace(this.entries[at]!, here);
    if (isHere(this.index)) {
      // The same visit, or its first tab: nothing to move.
      if (!entriesEqual(this.entries[this.index]!, here)) this._setCurrent(here);
    } else if (isHere(this.index - 1)) this.index -= 1;
    else if (isHere(this.index + 1)) this.index += 1;
    else this._setCurrent(here);
  }

  private _atShownTab(entry: HistoryEntry): HistoryEntry {
    return entry.kind === 'tab' && entry.tabId === undefined ? { ...entry, tabId: this.shownTabs.get(entry.sessionId) } : entry;
  }

  private _setCurrent(entry: HistoryEntry): void {
    this.entries = this.entries.map((old, index) => (index === this.index ? entry : old));
  }

  /** A session shows another tab. A step only when you are looking at that session. */
  showSessionTab(projectId: string, sessionId: string, tabId: string, looking: boolean): void {
    this.shownTabs.set(sessionId, tabId);
    if (looking) this.push({ kind: 'tab', projectId, sessionId, tabId });
  }

  back(apply: (entry: HistoryEntry) => void): void {
    if (this.canGoBack) this._moveTo(this.index - 1, () => apply(this.entries[this.index]!));
  }

  forward(apply: (entry: HistoryEntry) => void): void {
    if (this.canGoForward) this._moveTo(this.index + 1, () => apply(this.entries[this.index]!));
  }

  /** Back past every step `left` matches (all of them: before the first step). `apply` shows the page returned to. */
  leave(left: (entry: HistoryEntry) => boolean, apply: () => void): void {
    this._moveTo(this.entries.findLastIndex((entry, index) => index <= this.index && !left(entry)), apply);
  }

  private _moveTo(index: number, apply: () => void): void {
    this.index = index;
    this.navigating = true;
    try {
      apply();
    } finally {
      this.navigating = false;
    }
  }

  /**
   * Removes all entries matching the predicate, then collapses adjacent
   * identical entries so no-op back steps are not created.
   * The cursor is clamped to the surviving entry nearest the removed position.
   *
   * Hook point for future entity-cleanup (deleted conversations, closed tabs, etc.).
   */
  prune(predicate: (entry: HistoryEntry) => boolean): void {
    const keep = (entries: HistoryEntry[]) => flatten(entries.filter((e) => !predicate(e)));
    const retained = keep(this.entries);
    // Counted, not looked up: collapsing may drop the current entry for an identical one before it.
    this.index = Math.min(Math.max(keep(this.entries.slice(0, this.index + 1)).length - 1, 0), retained.length - 1);
    if (retained.length !== this.entries.length) this.entries = retained;
  }
}
