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

/**
 * Tracks a chronological back/forward navigation stack spanning both
 * view-level and tab-level navigations.
 *
 * - `push()` is a no-op while `back()`/`forward()` are applying an entry,
 *   which prevents reactive observers (e.g. SessionViewStore's tab reaction)
 *   from recording the restoration as a new entry.
 * - `prune()` removes entries for deleted entities and is a hook point for
 *   future entity-cleanup; it is not called in the initial iteration.
 */
export class NavigationHistoryStore {
  /** Observed by reference: every change replaces the array, never edits it, or a watched canGoBack stays stale. */
  entries: HistoryEntry[] = [];
  index = -1;

  /** Set to true while back/forward is being applied. Suppresses push(). */
  private navigating = false;
  /** The tab each session last showed: a return to a session is a step at that tab. */
  private readonly shownTabs = new Map<string, string>();
  /** Where the window is now (NavigationStore says). */
  here: () => HistoryEntry | undefined = () => undefined;

  constructor() {
    makeAutoObservable(this, {
      entries: observable.ref,
      here: false,
      canGoBack: true,
      canGoForward: true,
    });
  }

  forgetAccount(): void {
    this.entries = [];
    this.index = -1;
    this.shownTabs.clear();
  }

  get canGoBack(): boolean {
    return this.backIndex >= 0;
  }

  get canGoForward(): boolean {
    return this.forwardIndex >= 0;
  }

  /**
   * @@@already-here - Following what is on screen moves the window without a step (a split pane closed, focus moved),
   * so a step next to the cursor can be the very place the window is at. Back and Forward pass those by.
   */
  private isHere(entry: HistoryEntry): boolean {
    const here = this.here();
    if (!here) return false;
    if (entry.kind === 'tab' && here.kind === 'tab') {
      return entry.sessionId === here.sessionId && (entry.tabId === undefined || entry.tabId === this.shownTabs.get(here.sessionId));
    }
    return entriesEqual(entry, here);
  }

  private get backIndex(): number {
    return this.entries.findLastIndex((entry, index) => index < this.index && !this.isHere(entry));
  }

  private get forwardIndex(): number {
    return this.entries.findIndex((entry, index) => index > this.index && !this.isHere(entry));
  }

  push(entry: HistoryEntry): void {
    if (this.navigating) return;

    // Skip if identical to current entry (e.g. rapid re-activation of same tab)
    const current = this.entries[this.index];
    if (current && entriesEqual(current, entry)) return;
    if (current?.kind === 'tab' && entry.kind === 'tab' && current.sessionId === entry.sessionId) {
      // The session you are already on, named without a tab, is no new step.
      if (entry.tabId === undefined) return;
      // The visit now has its first tab: the same step.
      if (current.tabId === undefined) {
        this._setCurrent(entry);
        return;
      }
    }

    // The forward steps are dropped; over the size limit, the oldest one too.
    this.entries = [...this.entries.slice(0, this.index + 1), entry].slice(-MAX_STACK_SIZE);
    this.index = this.entries.length - 1;
  }

  private _setCurrent(entry: HistoryEntry): void {
    this.entries = this.entries.map((old, index) => (index === this.index ? entry : old));
  }

  /** A session came on screen: a step, whether or not it has been on screen before. */
  visitSession(projectId: string, sessionId: string): void {
    this.push({ kind: 'tab', projectId, sessionId, tabId: this.shownTabs.get(sessionId) });
  }

  /** A session shows another tab. A step only when you are looking at that session. */
  showSessionTab(projectId: string, sessionId: string, tabId: string, looking: boolean): void {
    this.shownTabs.set(sessionId, tabId);
    if (looking) this.push({ kind: 'tab', projectId, sessionId, tabId });
  }

  /**
   * Where you were before the first recorded navigation (a launch lands on a view without navigating to it). The stack
   * starts there, so the first step after a launch has somewhere to go back to, as the shell's own history does.
   */
  start(entry: HistoryEntry): void {
    if (this.index < 0) this.push(entry);
  }

  /** The step you are on moved within its view (a segment switched in place): it now records where you are. */
  replaceCurrent(entry: HistoryEntry): void {
    if (this.navigating) return;
    const current = this.entries[this.index];
    if (current?.kind !== 'view' || entry.kind !== 'view' || current.viewId !== entry.viewId) return;
    this._setCurrent(entry);
  }

  back(apply: (entry: HistoryEntry) => void): void {
    if (this.canGoBack) this._moveTo(this.backIndex, () => apply(this.entries[this.index]!));
  }

  forward(apply: (entry: HistoryEntry) => void): void {
    if (this.canGoForward) this._moveTo(this.forwardIndex, () => apply(this.entries[this.index]!));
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
