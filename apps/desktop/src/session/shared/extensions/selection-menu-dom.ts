import { ICON_ALIASES, ICON_BODIES } from '@gugu/session-ui/icon-bodies';
import { drawnItems, type FileSelectionAction, type SelectionMenuItem } from './file-selection';

/**
 * The one selection bar's DOM, drawn in the document whose selection it is: an App's page (by the runtime) and the host's
 * previews alike — one look, one order, one placement. What it holds is the scene's: the host's Copy · Cite · Comment
 * over a selection that is read (file-selection.ts), an editor's marks over one that is edited, an App's own buttons over
 * what it picked (`gugu.files.showSelectionBar`, API 83). Its colors are the App page's palette (`--em-*`) where there is
 * one, else the host's own tokens: the same rule reads right in both. It cannot import the host's menu classes (an App
 * page loads none of them), so it repeats their rules by hand: one lift and no border, keyboard focus shown by the
 * highlight, ❌ a focus ring.
 */
const CSS = `
.gugu-selection-menu { position: fixed; z-index: 2147483000; display: flex; flex-wrap: wrap; align-items: center; width: max-content; max-width: calc(100vw - 16px); box-sizing: border-box; gap: 2px; padding: 4px; margin: 0; border: none; border-radius: var(--em-radius-control, var(--radius-control));
  background: var(--em-background, var(--bg)); color: var(--em-foreground, var(--fg));
  box-shadow: var(--em-shadow-dialog, var(--shadow-popover)); font: inherit; font-size: 14px; line-height: 20px; }
.gugu-selection-menu[hidden] { display: none; }
.gugu-selection-menu > button { all: unset; display: inline-flex; align-items: center; justify-content: center; gap: 4px; box-sizing: border-box; height: 32px; min-width: 32px; padding: 0 10px; cursor: pointer; white-space: nowrap;
  border-radius: var(--em-radius-control, var(--radius-control)); }
.gugu-selection-menu > button[data-icon-only] { padding: 0 8px; }
.gugu-selection-menu > button[data-divided] { border-left: 1px solid var(--em-border, var(--border)); border-top-left-radius: 0; border-bottom-left-radius: 0; }
.gugu-selection-menu > button:hover, .gugu-selection-menu > button:focus-visible:not([data-pointer-focus]) { background: var(--em-hover, var(--hover)); }
.gugu-selection-menu > span { padding: 0 6px 0 8px; color: var(--em-foreground-muted, var(--text-secondary)); font-variant-numeric: tabular-nums; white-space: nowrap; }
.gugu-selection-menu kbd { font: inherit; font-size: 12px; color: var(--em-foreground-muted, var(--text-secondary)); }
`;

/**
 * One thing on the bar: a button (an icon from gugu's set by its lucide name, as `<gugu-icon name>` takes it, and/or words;
 * `title` for one without words; `shortcut` the key drawn after its words; `divided` a line before it), or `text`, words
 * that are not pressed (「2 处」).
 */
export type SelectionBarItem =
  | { id: string; label?: string; icon?: string; title?: string; shortcut?: string; divided?: boolean }
  | { text: string };

// The document keeps focus and its selection until the reader explicitly enters the actions.
export function selectionKey(menu: HTMLElement | null, event: KeyboardEvent) {
  if (!menu || menu.hidden || event.isComposing || event.defaultPrevented) return;
  const buttons = [...menu.querySelectorAll('button')];
  const current = buttons.findIndex(button => button === menu.ownerDocument.activeElement);
  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
  const enter = event.altKey && event.key === 'F10';
  if (!enter && (event.altKey || current < 0)) return;
  const index = enter ? 0 : ({ Home: 0, End: -1, ArrowLeft: current - 1, ArrowRight: (current + 1) % buttons.length } as Record<string, number>)[event.key];
  if (index === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  buttons.forEach(button => { button.tabIndex = button === buttons.at(index) ? 0 : -1; });
  buttons.at(index)?.focus({ preventScroll: true });
}

const STYLE_ID = 'gugu-selection-menu-style';

/** `bold`, `square-arrow-right` → the set's `Bold`, `SquareArrowRight` (an alias's glyph too); unknown: none. */
function iconBody(name: string): string | undefined {
  const exported = name.replace(/(^|-)([a-z0-9])/g, (_, __, letter: string) => letter.toUpperCase());
  return ICON_BODIES[exported] ?? ICON_BODIES[ICON_ALIASES[exported] ?? ''];
}

/** The bar's element, its items in the given order; a press keeps the selection where it is. */
export function drawSelectionBar(doc: Document, items: readonly SelectionBarItem[], press: (id: string) => void): HTMLElement {
  if (!doc.getElementById(STYLE_ID)) doc.head.append(Object.assign(doc.createElement('style'), { id: STYLE_ID, textContent: CSS }));
  const menu = doc.createElement('div');
  menu.className = 'gugu-selection-menu';
  menu.setAttribute('role', 'toolbar');
  menu.dataset.occludesBrowserPage = '';
  for (const item of items) {
    if ('text' in item) {
      menu.append(Object.assign(doc.createElement('span'), { textContent: item.text }));
      continue;
    }
    const button = doc.createElement('button');
    button.type = 'button';
    button.tabIndex = menu.querySelector('button') ? -1 : 0;
    const body = item.icon && iconBody(item.icon);
    if (body) {
      const icon = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('aria-hidden', 'true');
      icon.style.cssText = 'width:16px;height:16px;pointer-events:none';
      icon.innerHTML = body;
      button.append(icon);
    }
    if (item.label) button.append(item.label);
    else button.dataset.iconOnly = '';
    if (item.shortcut) button.append(Object.assign(doc.createElement('kbd'), { textContent: item.shortcut }));
    const name = item.title ?? item.label;
    if (name && !item.label) button.setAttribute('aria-label', name);
    if (item.title) button.title = item.title;
    if (item.divided) button.dataset.divided = '';
    button.dataset.fileSelectionAction = item.id;
    button.addEventListener('pointerdown', (event) => event.preventDefault());
    button.addEventListener('click', () => press(item.id));
    menu.append(button);
  }
  return menu;
}

// Agent is a host-local button, never a page action or an alias for the API 60 comment.
const ACTION_ICONS = { copy: 'copy', cite: 'reply', send: 'message-square' } as const;

/** The host's menu over a selection that is read: the table's buttons in its order (Copy only with words), then Agent. */
export function drawSelectionMenu(doc: Document, items: readonly SelectionMenuItem[], words: boolean, run: (action: FileSelectionAction) => void, agent?: { label: string; press: () => void }): HTMLElement {
  const bar: SelectionBarItem[] = drawnItems(items, words).map(item => ({ id: item.id, label: item.label, icon: ACTION_ICONS[item.id] }));
  if (agent) bar.push({ id: 'agent', label: agent.label, icon: 'square-arrow-right', divided: true });
  return drawSelectionBar(doc, bar, id => id === 'agent' ? agent!.press() : run(id as FileSelectionAction));
}

/**
 * Over the selection's box, or under it when there is no room above (never over the words, nor over what is picked next
 * below them); kept inside the viewport sideways; hidden while the
 * box is out of view. `rect: null` docks the bar at the bottom of the viewport, in the middle (a pick out of view, a finger's layout).
 * `rect` and `viewport` in the document's CSS px. Synchronous: called as the selection moves, the bar is where it is in
 * the same frame.
 */
export function placeSelectionMenu(menu: HTMLElement, rect: { x: number; y: number; width: number; height: number } | null, viewport: { width: number; height: number }): void {
  const gap = 8;
  if (!rect) {
    menu.hidden = false;
    menu.style.top = `${viewport.height - menu.offsetHeight - 2 * gap}px`;
    menu.style.left = `${Math.max(gap, (viewport.width - menu.offsetWidth) / 2)}px`;
    return;
  }
  const out = rect.y + rect.height < 0 || rect.y > viewport.height || rect.x + rect.width < 0 || rect.x > viewport.width;
  menu.hidden = out;
  if (out) return;
  const width = menu.offsetWidth, height = menu.offsetHeight;
  const above = rect.y - gap - height;
  const top = above >= gap ? above : Math.min(rect.y + rect.height + gap, viewport.height - gap - height);
  const left = Math.max(gap, Math.min(rect.x, viewport.width - width - gap));
  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;
}
