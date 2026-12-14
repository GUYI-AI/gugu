import { observable, runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { isImeComposing } from '@/lib/ime';
import { clippedElementBox, elementBox, isElementVisible } from '@/lib/platform/elementVisibility';
import { EdgeTrace } from '@/components/ui/EdgeTrace';
import { deepActiveElement, sessionNavigationFocus } from '@renderer/features/sidebar/session-navigation-focus';
import { heldPageElement } from '@renderer/features/browser/browser-host-focus';
import { keysPressed } from '@renderer/lib/commands/keyboard-dispatcher';
import { modalStore } from '@renderer/lib/modal/modal-store';
import { hasOpenModalDialog } from '@renderer/lib/modal/modal-open';
import { getPortalContainer } from '@renderer/lib/portal-container';
import { isDom } from '@shared/dom-realm';
import { requestDocument } from './aux-layers';
import { screenLayout } from './screen-layout';
import { focusScreenBlock } from './screen-layout-actions';

/**
 * @@@keyboard-regions - moving about without the mouse. A region is a list or a page on the screen, left to right: the
 * conversation list, agents, topics, then each pane's page. The F6 pair moves real focus between them; on a row (a topic, an agent, a
 * message, a listed file) j/k walk, J/K walk five, digits first count, Enter opens. The group's own head row is the topics' first
 * row: Enter there goes back to the main chat, on its newest message. The regions are read from the DOM
 * at the keypress, so a folded column, a split screen and a popped-out window need no case of their own.
 */
const SECTION = '[data-region="left-sidebar"], [data-inner-sidebar-section]';
const PANE = '[data-pane-content]';
const SIDEBAR_ROW = '[data-topic-row], [role="treeitem"]';
const MESSAGE_ROW = '[data-msg-id], [data-agent-conversation] [data-row-kind][data-item-id]';
const CHAT_ROW = '[data-region="left-sidebar"] [data-chat-row]';
/** The group's own row on top of its column (inner-sidebar-parts InnerHeadRowLayout). */
const HEAD_ROW = '[data-inner-head-open]';
const ROW = `${CHAT_ROW}, ${SIDEBAR_ROW}, ${MESSAGE_ROW}, [data-region-row]`;
const MESSAGE_BOX = '[data-testid="prompt-editor"], [data-testid="chat-composer"]';
const COMPOSER = `${MESSAGE_BOX}, [data-region="session-terminal"] .xterm-helper-textarea`;
/** What takes typing itself once focus is in it. */
const SURFACE = `${COMPOSER}, .cm-content:not([contenteditable="false"]), .xterm-helper-textarea, textarea:not([readonly]), [data-browser-page], [contenteditable="true"]`;
// The conversation list is a permanent region. Other listboxes own the keys while open.
const OVERLAY = '[role="dialog"], [role="menu"], [role="listbox"]:not([data-region="sidebar-chat-list"] [role="listbox"]), [cmdk-root]';
const JUMP = 5;
const LINE_PX = 40;

/** The region the keyboard went to, until the pointer or focus goes elsewhere. `row` = the row it stands on. */
const lit = observable.box<{ frame: HTMLElement; row: HTMLElement | null } | null>(null, { deep: false });
/** Where the keyboard last stood in a region. */
const lastRow = new WeakMap<HTMLElement, HTMLElement>();
/** A chat's pane → making it the chat's current one, as a press in it does. An agent's page does it on focus by itself. */
const paneCurrent = new WeakMap<Element, () => void>();
const madeFocusable = new WeakSet<HTMLElement>();
let count = '';

export function registerRegionPane(cell: HTMLElement, makeCurrent: () => void): () => void {
  paneCurrent.set(cell, makeCurrent);
  return () => { paneCurrent.delete(cell); };
}

const rootOf = (doc: Document): ParentNode => (doc === document ? (getPortalContainer()?.getRootNode() ?? doc) as ParentNode : doc);

function onScreen(element: HTMLElement): boolean {
  if (!isElementVisible(element) || element.closest('[inert]')) return false;
  const view = element.ownerDocument.defaultView!;
  const { clip } = clippedElementBox(element, { left: 0, top: 0, width: view.innerWidth, height: view.innerHeight });
  return clip.width > 1 && clip.height > 1;
}

const all = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
const drawn = (element: HTMLElement) => isElementVisible(element) && element.offsetHeight > 0;
/** One message of an agent's transcript is drawn as several blocks that carry its id. */
const keyOf = (row: HTMLElement): string | HTMLElement => row.dataset.itemId ?? row;
/** The main chat heads its topics (owner 12-13): the head row sits above the section, outside it. */
function headOf(frame: HTMLElement): HTMLElement | null {
  if (frame.dataset.innerSidebarSection !== 'topics') return null;
  const head = frame.closest('[data-region="inner-sidebar"]')?.querySelector<HTMLElement>(HEAD_ROW);
  return head && drawn(head) ? head : null;
}

/** The rows of a region from the top, one per message: its first block. An empty or folded topics section stays skipped. */
function rowsIn(frame: HTMLElement): HTMLElement[] {
  const rows = new Map<string | HTMLElement, HTMLElement>();
  const placed = all(frame, ROW).filter(drawn).map((row) => ({ row, top: row.getBoundingClientRect().top })).sort((a, b) => a.top - b.top);
  for (const { row } of placed) if (!rows.has(keyOf(row))) rows.set(keyOf(row), row);
  const head = rows.size > 0 ? headOf(frame) : null;
  return head ? [head, ...rows.values()] : [...rows.values()];
}

function regionsOf(doc: Document): HTMLElement[] {
  const root = rootOf(doc);
  const sections = all(root, SECTION).filter((section) => onScreen(section) && rowsIn(section).length > 0);
  const panes = all(root, PANE).filter(onScreen);
  // An App's block has no panes; a page outside the screen (the library, history) is the whole workspace.
  const blocks = all(root, '[data-screen-block]').filter((block) => onScreen(block) && !panes.some((pane) => sameBlock(block, pane)));
  const pages = panes.length + blocks.length > 0 ? [...panes, ...blocks] : all(root, '[data-workspace-content-surface]').filter(onScreen);
  return [...sections, ...pages]
    .map((frame) => {
      // Topics and My agents share a column. Moving left from chat reaches topics first.
      const column = frame.closest<HTMLElement>('[data-region="inner-sidebar"]') ?? frame;
      return { frame, box: elementBox(column), order: frame.dataset.innerSidebarSection === 'topics' ? 1 : 0 };
    })
    .sort((a, b) => a.box.left - b.box.left || a.box.top - b.box.top || a.order - b.order)
    .map(({ frame }) => frame);
}

/** A session's page is laid over its block rather than inside it. */
const blockIdOf = (element: Element) =>
  element.closest('[data-screen-page]')?.getAttribute('data-screen-page') ?? element.closest('[data-screen-block]')?.getAttribute('data-screen-block') ?? null;
const sameBlock = (block: HTMLElement, pane: HTMLElement) => blockIdOf(pane) === block.dataset.screenBlock;

/** Whether `element` is in this region. An App's page is drawn in a layer over the pane it belongs to, so it goes by place. */
function holds(frame: HTMLElement, element: Element): boolean {
  if (frame.contains(element) || headOf(frame)?.contains(element)) return true;
  if (element.localName !== 'webview' || frame.ownerDocument !== element.ownerDocument) return false;
  const inner = elementBox(element), outer = elementBox(frame);
  const x = inner.left + inner.width / 2, y = inner.top + inner.height / 2;
  return x > outer.left && x < outer.left + outer.width && y > outer.top && y < outer.top + outer.height;
}

/** Where the ring goes: a topic's button sits inside its row, a message's bubble inside its line. */
const ringOf = (row: HTMLElement) =>
  (row.matches('[data-topic-row]') ? row.closest<HTMLElement>('[role="listitem"]') : row.querySelector<HTMLElement>('[data-message-bubble], [data-user-card]')) ?? row;

function light(next: { frame: HTMLElement; row: HTMLElement | null } | null): void {
  const before = lit.get();
  if (before?.row && before.row !== next?.row) {
    ringOf(before.row).removeAttribute('data-keyboard-row');
    if (madeFocusable.delete(before.row)) before.row.tabIndex = -1;
  }
  if (next?.row) {
    ringOf(next.row).setAttribute('data-keyboard-row', '');
    lastRow.set(next.frame, next.row);
  }
  if (before?.row !== next?.row) count = '';
  if (next) watch(next.frame.ownerDocument);
  // The same region keeps its line: a step inside it must not run the line again.
  runInAction(() => lit.set(next));
}

/**
 * A scrollbar or resize-handle press still held (@@@press-keeps-ring): the ring it found, what was pressed, and
 * `passive`, where that press's own mousedown put focus: the pressed element or one round it. `early` until that
 * press's task is through or a key comes: a later focus change is someone else's.
 */
let pressing: {
  held: { frame: HTMLElement; row: HTMLElement | null }; pressed: Element; passive: HTMLElement | null; early: () => boolean;
} | null = null;
const watched = new WeakSet<Document>();
function watch(doc: Document): void {
  if (watched.has(doc)) return;
  watched.add(doc);
  // @@@press-keeps-ring — a press on a scrollbar or a panel's resize handle only scrolls or sizes: the ring stays, else
  // the next j/k would type into the message box. Its mousedown may still hand focus to the surface round the bar
  // (tabindex -1) or to the list: that focus is let be, and goes back to the ring's row once the press is through. A
  // focus taken meanwhile (Tab, a menu, the box) is kept, and the ring goes. Any other press is the pointer's: the ring
  // goes before its focus change could light the row it lands on.
  doc.addEventListener('pointerdown', (event) => {
    const held = lit.get();
    if (!held) return;
    if (!onChrome(event)) { light(null); return; }
    // Keys as the dispatcher counts them: a key ends the window as surely as the press's task does.
    const keys = keysPressed(doc);
    let task = true;
    doc.defaultView!.setTimeout(() => { task = false; });
    const now: NonNullable<typeof pressing> = { held, pressed: event.target as Element, passive: null, early: () => task && keysPressed(doc) === keys };
    pressing = now;
    const through = () => {
      doc.removeEventListener('pointerup', through, true);
      doc.removeEventListener('pointercancel', through, true);
      if (pressing === now) pressing = null;
      const home = held.row ?? held.frame, at = focused(doc);
      if (lit.get() !== held || at === home) return;
      // A key while held is the person moving on their own: wherever it took focus, even back to where the press put it.
      if (at && at === now.passive && keysPressed(doc) === keys && home.isConnected) home.focus({ preventScroll: true });
      else light(null);
    };
    doc.addEventListener('pointerup', through, true);
    doc.addEventListener('pointercancel', through, true);
  }, true);
  doc.addEventListener('focusin', (event) => {
    const now = lit.get();
    const target = event.composedPath()[0];
    if (now && now === pressing?.held) {
      if (pressing.early() && isDom(target, 'HTMLElement') && target.contains(pressing.pressed)) pressing.passive = target;
      return;
    }
    if (!now || now.frame.ownerDocument !== doc || !isDom(target, 'HTMLElement') || target.closest(OVERLAY)) return;
    if (!holds(now.frame, target) || target.closest(COMPOSER)) light(null);
    else if (target !== now.row) light({ frame: now.frame, row: target.matches(ROW) ? target : null });
  }, true);
}

function focusRow(frame: HTMLElement, row: HTMLElement): void {
  sessionNavigationFocus.setFocusLayer('nav');
  // A tab stop while it is stood on: a menu closing gives focus back to a tab stop only, else to the first one inside.
  if (row.tabIndex < 0) { row.tabIndex = 0; madeFocusable.add(row); }
  light({ frame, row });
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest' });
}

function enter(frame: HTMLElement): void {
  const block = blockIdOf(frame);
  if (block && screenLayout.blocks.has(block)) focusScreenBlock(block);
  paneCurrent.get(frame.closest('[data-pane-cell]') ?? frame)?.();
  const rows = rowsIn(frame);
  if (rows.length > 0) {
    const last = lastRow.get(frame);
    const open = rows.find((row) => row.matches('[aria-current="page"], [data-active], [data-chat-row][aria-selected="true"]'));
    const newest = rows[0].matches(MESSAGE_ROW) ? rows.at(-1)! : rows[0];
    focusRow(frame, open ?? (last && rows.includes(last) ? last : newest));
    return;
  }
  const surface = all(frame, SURFACE).find(drawn) ?? all(rootOf(frame.ownerDocument), 'webview').find((page) => drawn(page) && holds(frame, page));
  sessionNavigationFocus.setFocusLayer(surface ? 'composer' : 'nav');
  // The line comes after focus for a surface: focusing it may first move focus out of the region before.
  (surface ?? frame).focus({ preventScroll: true });
  light({ frame, row: null });
}

function focused(doc: Document): HTMLElement | null {
  const held = heldPageElement(rootOf(doc), doc.defaultView?.name ?? '');
  if (held) return held;
  const active = deepActiveElement(doc);
  return isDom(active, 'HTMLElement') && active !== doc.body ? active : null;
}

/** A modal or an open menu owns the keyboard. */
const taken = (doc: Document) => modalStore.isOpen || hasOpenModalDialog(doc) || !!focused(doc)?.closest(OVERLAY);

/** The next region to the right (`1`) or left (`-1`), around the ends. */
export function moveRegion(step: 1 | -1, doc: Document = requestDocument()): boolean {
  if (taken(doc)) return false;
  const regions = regionsOf(doc);
  if (regions.length === 0) return false;
  const active = focused(doc);
  const at = active ? regions.findIndex((frame) => holds(frame, active)) : -1;
  enter(regions[at < 0 ? (step > 0 ? 0 : regions.length - 1) : (at + step + regions.length) % regions.length]);
  return true;
}

/** The message box of the region in use, else of the block in use; an agent whose own page is a terminal has that terminal. */
export function focusComposer(doc: Document = requestDocument()): boolean {
  if (taken(doc)) return false;
  const boxes = all(rootOf(doc), COMPOSER).filter(onScreen);
  const active = focused(doc);
  const pane = active?.closest(PANE);
  const block = active ? blockIdOf(active) : null;
  const box = boxes.find((candidate) => pane?.contains(candidate)) ?? boxes.find((candidate) => blockIdOf(candidate) === (block ?? screenLayout.focusedBlockId)) ?? boxes[0];
  if (!box) return false;
  sessionNavigationFocus.setFocusLayer('composer');
  light(null);
  box.focus();
  return true;
}

/** Where a pane's messages scroll: an agent's transcript, or a chat's list. */
const TAIL_SCROLLER = '[data-agent-conversation] [data-chat-scroll], [data-unread-stream-surface="main"]';
/** A chat's "back to latest": shown while its list holds an older stretch without the newest messages. */
const TAIL_NOTICE = '[data-testid="chat-tail-notice"]';
/** A chat still reading its messages, with none drawn yet (ChatAreaPanel): neither its newest message nor its box. */
const READING = '[data-testid="chat-message-list"][role="status"]';
const TAIL_WAIT_MS = 10_000;

/**
 * A handoff still waiting belongs to the key that started it: any key (a modifier alone is not one) or press after it,
 * even where focus already is (typing on in the box, clicking back into it), drops it. Keys are counted by the
 * dispatcher as they arrive; `quiet()` until then, `done()` stops listening for presses. Dragging another list's
 * scrollbar, or the resize handle that lies over a sidebar's bar, only scrolls or sizes it and is not a press; one on
 * `own`, the list the handoff is bringing to its latest, is.
 */
function untouched(doc: Document, own?: Element): { quiet: () => boolean; done: () => void } {
  const keys = keysPressed(doc);
  let touched = false;
  const touch = (event: PointerEvent) => {
    if (onChrome(event) && !own?.contains(event.target as Element)) return;
    touched = true;
    done();
  };
  const done = () => doc.removeEventListener('pointerdown', touch, true);
  doc.addEventListener('pointerdown', touch, true);
  return { quiet: () => !touched && keysPressed(doc) === keys, done };
}

/**
 * A primary press on a panel's resize handle, or past the client box of a scrolling element: on its scrollbar, not on
 * anything inside it.
 */
function onChrome(event: PointerEvent): boolean {
  const target = event.target;
  if (event.button !== 0 || !isDom(target, 'Element')) return false;
  if (target.closest('[data-panel-resize-handle]')) return true;
  const scrolls = target.scrollHeight > target.clientHeight || target.scrollWidth > target.clientWidth;
  const box = target.getBoundingClientRect();
  const x = event.clientX - box.left - target.clientLeft, y = event.clientY - box.top - target.clientTop;
  return scrolls && (x >= target.clientWidth || y >= target.clientHeight);
}

/**
 * On to the newest message of `frame`, while `still()` holds. A long list mounts only the rows near its view and may
 * hold an older stretch: it goes back to its latest the way its own button does, and the keyboard follows once the
 * tail is drawn. False when there is no message to go to.
 */
function focusNewest(frame: HTMLElement, still: () => boolean): boolean {
  const newest = () => rowsIn(frame).filter((row) => row.matches(MESSAGE_ROW)).at(-1);
  const scroll = frame.querySelector<HTMLElement>(TAIL_SCROLLER);
  const atTail = () => !frame.querySelector(TAIL_NOTICE) && (!scroll || scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 1);
  if (atTail()) {
    const row = newest();
    if (row) focusRow(frame, row);
    return !!row;
  }
  const view = frame.ownerDocument.defaultView!;
  const deadline = view.performance.now() + TAIL_WAIT_MS;
  const input = untouched(frame.ownerDocument, frame);
  const toTail = () => {
    const notice = frame.querySelector<HTMLElement>(TAIL_NOTICE);
    if (notice) notice.click();
    else if (scroll) scroll.scrollTop = scroll.scrollHeight;
  };
  toTail();
  const settle = () => {
    if (!input.quiet() || !still() || taken(frame.ownerDocument)) return input.done();
    const row = atTail() ? newest() : undefined;
    if (row) {
      input.done();
      focusRow(frame, row);
    } else if (view.performance.now() < deadline) {
      // The newer stretch is still being read in: its button is still there and is not pressed twice.
      if (!frame.querySelector(TAIL_NOTICE)) toTail();
      view.requestAnimationFrame(() => view.requestAnimationFrame(settle));
    } else input.done();
  };
  view.requestAnimationFrame(() => view.requestAnimationFrame(settle));
  return true;
}

/** Esc in the message box: on to the newest message of the same conversation. */
export function leaveComposer(doc: Document): boolean {
  const editor = focused(doc);
  const frame = editor?.closest<HTMLElement>(PANE);
  if (!frame || !editor?.closest(MESSAGE_BOX) || taken(doc)) return false;
  return focusNewest(frame, () => editor.isConnected && focused(doc) === editor);
}

/**
 * Enter on the group's head row: the main chat opens in the pane beside the column, and the keyboard goes on to its
 * newest message, or to its message box once it has read that there is none. The column and the pane are drawn apart:
 * wait for one pane on screen to hold the group's own chat, drawn into its slot and read, and hand over only while that
 * same slot stays in that same pane. An open that raised another window, which already shows the group, retires here.
 */
function openMainChat(head: HTMLElement): void {
  const doc = head.ownerDocument;
  const view = doc.defaultView!;
  const chatId = head.closest<HTMLElement>('[data-inner-head]')?.dataset.innerHead;
  if (!chatId) throw new Error('the head row is outside its group');
  const slotOf = `[data-chat-slot="${CSS.escape(chatId)}"]`;
  head.click();
  // Anything the person did meanwhile (a click, another key) wins.
  const input = untouched(doc);
  const still = () => doc.hasFocus() && (lit.get()?.row === head || focused(doc) === head);
  // The group's chat where it is drawn: one slot with something in it, wherever the column has scrolled.
  const target = () => {
    const found = regionsOf(doc).filter((region) => region.matches(PANE))
      .flatMap((pane) => all(pane, slotOf).filter(drawn).map((slot) => ({ pane, slot })));
    return found.length === 1 ? found[0] : undefined;
  };
  const deadline = view.performance.now() + TAIL_WAIT_MS;
  const settle = () => {
    if (!input.quiet() || !still()) return input.done();
    const chat = target();
    const read = chat && !chat.slot.querySelector(READING) && chat.slot.querySelector(`${MESSAGE_ROW}, ${MESSAGE_BOX}`);
    if (chat && read) {
      input.done();
      const same = () => { const now = target(); return now?.slot === chat.slot && now.pane === chat.pane; };
      if (!focusNewest(chat.pane, () => still() && same())) enter(chat.pane);
    } else if (view.performance.now() < deadline) view.requestAnimationFrame(settle);
    // A read slower than the wait leaves the keyboard on the group's row.
    else input.done();
  };
  view.requestAnimationFrame(settle);
}

/** The sidebar row the keyboard stands on: ⌃R / ⌃P / ⌃X act on it rather than on the open agent. */
export function keyboardSidebarRow(): HTMLElement | null {
  const row = standing()?.row;
  return row?.matches(SIDEBAR_ROW) ? row : null;
}

/** Walk `steps` rows. A long list draws only the rows near the screen: what is left is walked as the next ones appear. */
function walk(frame: HTMLElement, from: HTMLElement, steps: number): void {
  const rows = rowsIn(frame);
  const at = rows.findIndex((row) => keyOf(row) === keyOf(from));
  const to = Math.max(0, Math.min(rows.length - 1, at + steps));
  if (at < 0 || to === at) return;
  focusRow(frame, rows[to]);
  const left = steps - (to - at);
  if (left !== 0) requestAnimationFrame(() => { if (lit.get()?.row === rows[to]) walk(frame, rows[to], left); });
}

function scrollPage(frame: HTMLElement, steps: number): void {
  const scroller = [frame, ...all(frame, '*')].find((box) => box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY) && isElementVisible(box));
  scroller?.scrollBy({ top: steps * LINE_PX });
}

function openRow(row: HTMLElement): boolean {
  if (row.matches(HEAD_ROW)) {
    openMainChat(row);
    return true;
  }
  if (row.matches(MESSAGE_ROW)) {
    const target = ringOf(row);
    const { left, top, height } = elementBox(target);
    const view = target.ownerDocument.defaultView!;
    const unused = target.dispatchEvent(new (view as Window & typeof globalThis).MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, button: 2, clientX: left + 16, clientY: Math.max(16, Math.min(top + height / 2, view.innerHeight - 16)) }));
    // An agent's steps have no menu: opening them is unfolding them.
    if (unused) row.querySelector<HTMLElement>('[aria-expanded]')?.click();
    return true;
  }
  if (!row.matches(`${CHAT_ROW}, ${SIDEBAR_ROW}`)) return false;
  // The row opens itself on Enter; the chat it opens then takes the keyboard. One already open has nothing to open.
  sessionNavigationFocus.setFocusLayer('composer');
  return row.matches('[aria-current="page"], [data-active]') && focusComposer(row.ownerDocument);
}

/**
 * Where the keyboard stands, with nothing open over it. A dialog opened from a row's menu has only the menu's gone item
 * to give focus back to and leaves it nowhere: the line is still where it was, so the row takes focus again.
 */
function standing(): { frame: HTMLElement; row: HTMLElement | null } | null {
  const now = lit.get();
  if (!now) return null;
  const doc = now.frame.ownerDocument;
  if (modalStore.isOpen || hasOpenModalDialog(doc)) return null;
  const active = deepActiveElement(doc);
  if (active === (now.row ?? now.frame)) return now;
  if (active !== doc.body || !now.row || !now.frame.isConnected) return null;
  if (now.row.isConnected) focusRow(now.frame, now.row);
  else enter(now.frame);
  return lit.get();
}

/** j/k and the arrows: 1 down, -1 up, 0 another key. */
const stepOf = (key: string) => (/^(j|ArrowDown)$/i.test(key) ? 1 : /^(k|ArrowUp)$/i.test(key) ? -1 : 0);

const MODIFIER = /^(Shift|Control|Alt|AltGraph|Meta|CapsLock)$/;
/** Someone else's key: already used, or a chord (the command table's). */
const isOthers = (event: KeyboardEvent) => event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey;

/** Enter opens the row. Elsewhere, and on a row that opens itself, Enter is the page's. */
const opens = (row: HTMLElement | null) => !!row && openRow(row);

function move(now: { frame: HTMLElement; row: HTMLElement | null }, steps: number): void {
  if (now.row) walk(now.frame, now.row, steps);
  else scrollPage(now.frame, steps);
}

/** Letters are keys only while the keyboard stands on a row (or on a page that takes no typing). Returns whether the key was used. */
export function regionKey(event: KeyboardEvent): boolean {
  const { key } = event;
  if (!lit.get() || MODIFIER.test(key)) return false;
  const pressed = count;
  count = '';
  const now = isOthers(event) ? null : standing();
  if (!now) return false;
  // Still picking a candidate: the input method's, neither a step nor the start of a message. Space stays the page's too.
  if (isImeComposing(event) || key === ' ') return true;
  const step = stepOf(key);
  if (step !== 0) move(now, Number(pressed || 1) * (event.shiftKey ? JUMP : 1) * step);
  else if (key === 'Enter') {
    if (!opens(now.row)) return true;
  } else if (key.length > 1) return false;
  else if (/^\d$/.test(key)) count = String(Number(pressed + key) || '').slice(0, 3);
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/** The line round the region the keyboard went to: it runs once and stays, quieter (tokens.css @@@edge-trace). */
export const KeyboardRegionEdge = observer(function KeyboardRegionEdge() {
  useEffect(() => () => light(null), []);
  const now = lit.get();
  return now ? createPortal(
    <span aria-hidden className="gg-region-edge"><EdgeTrace /></span>,
    now.frame,
  ) : null;
});
