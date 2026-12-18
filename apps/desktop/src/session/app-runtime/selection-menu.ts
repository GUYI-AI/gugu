import { fileRefOf, type AppFileRef } from '@shared/extensions/app-runtime-protocol';
import { selectionFileKey, type SelectionMenuItem } from '@shared/extensions/file-selection';
import { drawSelectionBar, drawSelectionMenu, placeSelectionMenu, selectionKey, type SelectionBarItem } from '@shared/extensions/selection-menu-dom';
import { guguError, type GuguHost } from './host';

/**
 * The page's one selection bar (selection-menu-dom.ts), drawn here so it is where the selection is in the same frame —
 * nothing asked of the host until a press. Not while the pointer is still selecting; not while the selection is out of
 * view; never two at once. It holds either
 * - `gugu.files.showSelection` (API 60, file-selection.ts): the host's selection menu, from the table the file came with
 *   (`files.open`). Copy is the host's clipboard; Cite and Comment (wire `send`) hand the selection to the host in the
 *   person's gesture (`filesSelectionAction`); or
 * - `gugu.files.showSelectionBar` (API 83): the page's own buttons over what it picked or is editing (an editor's marks,
 *   an App's picks); a press is told back to the page, which keeps the bar or takes it away. Shown, it is the one drawn.
 */
export function selectionMenuApi(host: GuguHost) {
  const menus = new Map<string, SelectionMenuItem[]>();
  type Box = { x: number; y: number; width: number; height: number };
  type Shown = { file: AppFileRef; places: unknown; text?: string; code?: boolean; rect: Box };
  type Bar = { rect: Box | null; items: SelectionBarItem[]; press: (id: string) => void };
  let shown: Shown | null = null;
  let bar: Bar | null = null;
  let menu: HTMLElement | null = null;
  let pressing = false;
  let touchId: number | null = null;
  // While the file menu (showContextMenu) is open: two menus never on screen at once.
  let held = false;
  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

  // A press goes to the bar shown now: the same buttons told again keep their node but bring a new onPress.
  const drawBar = (current: Bar) => {
    menu = drawSelectionBar(document, current.items, (id) => bar!.press(id));
    document.body.append(menu);
    placeSelectionMenu(menu, current.rect, viewport());
  };

  const draw = () => {
    const previous = menu?.parentElement;
    if (previous?.hasAttribute('data-file-selection-header')) previous.hidden = true;
    menu?.remove();
    menu = null;
    if (pressing || held) return;
    if (bar) return drawBar(bar);
    if (!shown) return;
    const items = menus.get(selectionFileKey(shown.file));
    if (!items?.length) return;
    const title = document.querySelector<HTMLElement>('[data-file-selection-header]');
    const located = Array.isArray(shown.places) && shown.places.length > 0 && shown.places.length <= 8 && (shown.text?.length ?? 0) <= 16 * 1024;
    const available = located ? items : items.filter(item => item.id === 'copy');
    const rect = shown.rect;
    // A press acts on the selection shown now: a moved one keeps this node but has its new place.
    menu = drawSelectionMenu(document, available, Boolean(shown.text), (action) => {
      const current = shown!;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      if (action === 'copy') void host.clipboard?.writeText(current.text ?? '');
      else void host.appFiles.selectionAction?.({ action, file: current.file, places: current.places, ...(current.text ? { text: current.text } : {}), ...(current.code ? { code: true } : {}), rect: current.rect, viewport });
      shown = null;
      draw();
    });
    (title ?? document.body).append(menu);
    placeSelectionMenu(menu, rect, { width: window.innerWidth, height: window.innerHeight });
    if (title) title.hidden = menu.hidden || !menu.childElementCount;
  };

  // Listened for from the first selection shown: a program or a worker has no document and never shows one.
  let listening = false;
  const listen = () => {
    if (listening) return;
    listening = true;
    document.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || (menu && event.composedPath().includes(menu))) return;
      pressing = true;
      touchId = event.pointerType === 'touch' ? event.pointerId : null;
      draw();
    }, true);
    const end = () => {
      if (!pressing) return;
      pressing = false;
      touchId = null;
      draw();
    };
    for (const ended of ['pointerup', 'pointercancel']) document.addEventListener(ended, end, true);
    document.addEventListener('click', event => {
      if (touchId !== null && event.detail > 0 && 'pointerId' in event && touchId === event.pointerId) end();
    }, true);
  };

  return {
    keydown: (event: KeyboardEvent) => selectionKey(menu, event),
    /** The file menu opened: the selection menu goes until the page tells a selection again, as a host preview's goes on a press. */
    hold() {
      held = true;
      draw();
      return () => { held = false; shown = null; };
    },
    /** The table an opened file came with, kept for its selections on this page. */
    remember(entry: unknown, items: SelectionMenuItem[] | undefined) {
      if (items) menus.set(selectionFileKey(fileRefOf(entry)), items);
    },
    show(selection: unknown) {
      listen();
      if (selection === null || selection === undefined) { shown = null; draw(); return; }
      const { file, places, text, code, rect } = selection as Partial<Shown>;
      if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) throw guguError('invalid', 'files.showSelection takes null or { file, places, text?, code?, rect } (CSS px)');
      const next = { file: fileRefOf(file), places, ...(typeof text === 'string' && text ? { text } : {}), ...(code === true ? { code } : {}), rect };
      // Moved, not drawn again: the same pick in the same file only takes its new place.
      const moved = !bar && menu && menu.parentElement === document.body && shown && JSON.stringify([shown.file, shown.places, shown.text]) === JSON.stringify([next.file, next.places, next.text]);
      shown = next;
      if (moved) placeSelectionMenu(menu!, rect, { width: window.innerWidth, height: window.innerHeight });
      else draw();
    },
    /** The page's own bar (API 83), or null when it goes. The same items again only move it. */
    showBar(value: unknown) {
      listen();
      if (value === null || value === undefined) { bar = null; draw(); return; }
      const { rect, items, onPress } = value as { rect?: Box | null; items?: unknown; onPress?: unknown };
      const box = rect === null || (!!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite));
      const item = (one: unknown) => !!one && typeof one === 'object' && (typeof (one as { text?: unknown }).text === 'string'
        || (typeof (one as { id?: unknown }).id === 'string' && ['label', 'icon', 'title', 'shortcut'].every((key) => ['undefined', 'string'].includes(typeof (one as Record<string, unknown>)[key]))));
      if (!box || !Array.isArray(items) || !items.length || !items.every(item) || typeof onPress !== 'function') {
        throw guguError('invalid', 'files.showSelectionBar takes null or { rect: { x, y, width, height } (CSS px) | null, items: [{ id, label?, icon?, title?, shortcut?, divided? } | { text }], onPress(id) }');
      }
      const next: Bar = { rect: rect ?? null, items: items as SelectionBarItem[], press: (id) => (onPress as (id: string) => void)(id) };
      const moved = bar && menu && menu.parentElement === document.body && JSON.stringify(bar.items) === JSON.stringify(next.items);
      bar = next;
      if (moved) placeSelectionMenu(menu!, next.rect, viewport());
      else draw();
    },
  };
}
