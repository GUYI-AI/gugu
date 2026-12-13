import { ICON_BODIES } from '@gugu/session-ui/icon-bodies';
import { drawnItems, type FileSelectionAction, type SelectionMenuItem } from './file-selection';

/**
 * The one selection menu's DOM (file-selection.ts), drawn in the document whose selection it is: an App's page (by the
 * runtime) and the host's text preview alike — one look, one order, one placement. Its colors are the App page's
 * palette (`--em-*`) where there is one, else the host's own tokens: the same rule reads right in both. It cannot import
 * the host's menu classes (an App page loads none of them), so it repeats their rules by hand: one lift and no border,
 * keyboard focus shown by the highlight, ❌ a focus ring.
 */
const CSS = `
.gugu-selection-menu { position: fixed; z-index: 2147483000; display: flex; flex-wrap: wrap; width: max-content; max-width: calc(100vw - 16px); box-sizing: border-box; gap: 2px; padding: 4px; margin: 0; border: none; border-radius: var(--em-radius-control, var(--radius-control));
  background: var(--em-background, var(--bg)); color: var(--em-foreground, var(--fg));
  box-shadow: var(--em-shadow-dialog, var(--shadow-popover)); font: inherit; font-size: 14px; line-height: 20px; }
.gugu-selection-menu[hidden] { display: none; }
.gugu-selection-menu > button { all: unset; display: inline-flex; align-items: center; gap: 4px; box-sizing: border-box; height: 32px; padding: 0 10px; cursor: pointer; white-space: nowrap;
  border-radius: var(--em-radius-control, var(--radius-control)); }
.gugu-selection-menu > button[data-file-selection-action="agent"] { border-left: 1px solid var(--border); border-top-left-radius: 0; border-bottom-left-radius: 0; }
.gugu-selection-menu > button:hover, .gugu-selection-menu > button:focus-visible:not([data-pointer-focus]) { background: var(--em-hover, var(--hover)); }
`;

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

/** The menu's element, its buttons in the table's order (Copy only with words); a press keeps the selection where it is. */
export function drawSelectionMenu(doc: Document, items: readonly SelectionMenuItem[], words: boolean, run: (action: FileSelectionAction) => void, agent?: { label: string; press: () => void }): HTMLElement {
  if (!doc.getElementById(STYLE_ID)) doc.head.append(Object.assign(doc.createElement('style'), { id: STYLE_ID, textContent: CSS }));
  const menu = doc.createElement('div');
  menu.className = 'gugu-selection-menu';
  menu.setAttribute('role', 'toolbar');
  menu.dataset.occludesBrowserPage = '';
  // Agent is a host-local button, never a page action or an alias for the API 60 comment.
  const icons = { copy: 'Copy', cite: 'Reply', send: 'MessageSquare', agent: 'SquareArrowRight' };
  const add = (id: keyof typeof icons, label: string, press: () => void) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.tabIndex = menu.childElementCount ? -1 : 0;
    const icon = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.style.cssText = 'width:16px;height:16px;pointer-events:none';
    icon.innerHTML = ICON_BODIES[icons[id]]!;
    button.append(icon, label);
    button.dataset.fileSelectionAction = id;
    button.addEventListener('pointerdown', (event) => event.preventDefault());
    button.addEventListener('click', press);
    menu.append(button);
  };
  for (const item of drawnItems(items, words)) add(item.id, item.label, () => run(item.id));
  if (agent) add('agent', agent.label, agent.press);
  return menu;
}

/**
 * Under the selection's box, or over it when there is no room below; kept inside the viewport sideways; hidden while the
 * box is out of view. `rect` and `viewport` in the document's CSS px. Synchronous: called as the selection moves, the
 * menu is where it is in the same frame.
 */
export function placeSelectionMenu(menu: HTMLElement, rect: { x: number; y: number; width: number; height: number }, viewport: { width: number; height: number }): void {
  const out = rect.y + rect.height < 0 || rect.y > viewport.height || rect.x + rect.width < 0 || rect.x > viewport.width;
  menu.hidden = out;
  if (out) return;
  const gap = 8, width = menu.offsetWidth, height = menu.offsetHeight;
  const below = rect.y + rect.height + gap;
  const top = below + height <= viewport.height - gap ? below : Math.max(gap, rect.y - gap - height);
  const left = Math.max(gap, Math.min(rect.x, viewport.width - width - gap));
  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;
}
