import type { Hotkey } from '@tanstack/hotkeys';
import { z } from 'zod';
import type { ContentMenuEntry, ContentMenuItem } from '../content-context-menu';
import { fileRefOf, type AppFileRef } from './app-runtime-protocol';
import { placeTarget, selectionPick, type FileReference, type FileSelectionPick, type SelectionPlace } from './file-selection';
import { parseGroupFileLink, type GroupFileLink } from '@gugu/core/shared/ui/guguLink';
import type { AnnotationConversation } from '../browser-annotation';
import { fileViewerMenuItems, type FileViewerMenuAction } from '../preview/file-viewer-menu';
import { RESOURCE_ACTIONS } from '../resource-actions';
import type { HostCatalog } from '../../../../shared/host-localization';

/** App labels/actions cross the bridge; the shared host keeps presentation and selection. An item with `items` opens
 * them beside it (the host's submenu); ids are unique across the whole menu, and only leaves are picked. `checked`, `danger`,
 * `title`, `person` (API 38), `program` (API 51), `fold`, `alone` and `hotkey` (API 62) only say how a row looks or where
 * the host's menu rule places it (content-context-menu.ts contentMenuLayout): a wrong one is left out, the row stays. */
/** A key the host can name on a row's end: modifiers, then one key or 'Click' ('Mod+Click', 'F2', 'Delete'). */
const HOTKEY = /^((Mod|Control|Alt|Shift|Meta)\+)*[A-Za-z0-9]+$/;

/**
 * API 68 `file` (an opened file's entry, its `version` the one shown): two things, never one for the other — `selection`, what
 * the person selected (as `files.showSelection` says it; a press never makes one), and `place`, the `{ at }` under the pointer.
 */
export interface AppFileMenu { ref: AppFileRef; version?: number; pick: FileSelectionPick | null; place: SelectionPlace | null }
// Words without places too: a view whose lines are not the file's (a JSON tree) quotes its words beside the file.
const pick = z.object({ ...selectionPick, places: selectionPick.places.optional() }).strict().refine((given) => given.places || given.text);
const place = selectionPick.places.element.omit({ label: true });

export function appContextMenuOf(args: Record<string, unknown>): { x: number; y: number; items: ContentMenuItem[]; file?: AppFileMenu } {
  if (typeof args.x !== 'number' || !Number.isFinite(args.x) || typeof args.y !== 'number' || !Number.isFinite(args.y) || !Array.isArray(args.items)) {
    throw new Error('showContextMenu needs finite x/y and an items array');
  }
  const { placed, picked } = fileSelectionOf(args);
  const version = (args.file as { version?: unknown } | null | undefined)?.version;
  const ids = new Set<string>();
  const itemsOf = (list: unknown[]): ContentMenuItem[] => list.map((raw: unknown): ContentMenuItem => {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid context menu item');
    const item = raw as Record<string, unknown>;
    if (item.type === 'separator') return { type: 'separator' };
    if (typeof item.id !== 'string' || !item.id || ids.has(item.id) || typeof item.label !== 'string' || !item.label.trim()) throw new Error('Context menu items need unique ids and labels');
    if (item.enabled !== undefined && typeof item.enabled !== 'boolean') throw new Error('Context menu enabled must be a boolean');
    if (item.items !== undefined && (!Array.isArray(item.items) || !item.items.length)) throw new Error('Context menu items must be a non-empty array');
    ids.add(item.id);
    // Presentation hints: one of the wrong type is dropped (the row is drawn without it), never the whole menu.
    const flag = (value: unknown) => typeof value === 'boolean' ? value : undefined;
    const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
    const hints = {
      checked: flag(item.checked), danger: flag(item.danger), title: text(item.title), person: text(item.person), program: text(item.program),
      fold: item.fold === true ? true as const : undefined, alone: text(item.alone), hotkey: typeof item.hotkey === 'string' && HOTKEY.test(item.hotkey) ? item.hotkey as Hotkey : undefined,
    };
    return {
      id: item.id, label: item.label,
      ...(item.enabled === undefined ? {} : { enabled: item.enabled }),
      ...Object.fromEntries(Object.entries(hints).filter(([, value]) => value !== undefined)),
      ...(item.items === undefined ? {} : { items: itemsOf(item.items as unknown[]) }),
    };
  });
  const items = itemsOf(args.items);
  if (args.file === undefined) return { x: args.x, y: args.y, items };
  return { x: args.x, y: args.y, items, file: {
    ref: fileRefOf(args.file),
    ...(Number.isSafeInteger(version) && (version as number) > 0 ? { version: version as number } : {}),
    pick: picked?.data ? { ...picked.data, places: picked.data.places ?? [] } : null,
    place: placed?.data ?? null,
  } };
}

function fileSelectionOf(args: Record<string, unknown>) {
  if (args.file === undefined && (args.selection !== undefined || args.place !== undefined)) throw new Error('showContextMenu takes a selection or a place only with its file');
  const placed = args.place === undefined ? null : place.safeParse(args.place);
  if (placed && !placed.success) throw new Error('showContextMenu place is { at } (where the pointer is in the file)');
  const picked = args.selection === undefined ? null : pick.safeParse(args.selection);
  if (picked && !picked.success) throw new Error('showContextMenu selection is { places?: [{ at, label? }] (1–8), text?, code? }, with places or text');
  return { placed, picked };
}

/** An App's rows in a host menu: ids kept apart from the host's own rows (`app:`); a pick answers the App its own id. */
export function appMenuEntries(items: ContentMenuItem[], picked: (id: string) => void): ContentMenuEntry[] {
  return items.map((item): ContentMenuEntry => item.type === 'separator' ? item
    : item.items ? { ...item, id: `app:${item.id}`, items: appMenuEntries(item.items, picked) }
      : { ...item, id: `app:${item.id}`, click: () => picked(item.id) });
}

/** What an App's file menu leaves to the window, on either host: the composer and the send picker are there. */
export const APP_FILE_MENU_METHOD = 'extensions.appFileMenu';
export interface AppFileMenuAsk {
  action: 'comment-selection' | 'quote-file' | (typeof RESOURCE_ACTIONS)[number]['id'];
  conversation: AnnotationConversation | null;
  file: FileReference;
  pick: FileSelectionPick | null;
  link: GroupFileLink | null;
}

/**
 * An App's file menu (API 68), one for both hosts: the host's file menu (file-viewer-menu.ts) about the page's file — its
 * quotes into `conversation`, its gugu URL at the place under the pointer — the App's rows after it. A host runs Copy
 * and its editor's actions itself and hands the rest to the window (`ask`).
 */
export function appFileMenuItems(menu: AppFileMenu, named: { conversation: AnnotationConversation | null; file: FileReference | null }, copy: HostCatalog,
  run: { copy: (text: string) => unknown; ask: (ask: AppFileMenuAsk) => unknown; edit?: (action: Exclude<FileViewerMenuAction, AppFileMenuAsk['action']>) => unknown },
  appItems: ContentMenuEntry[], editing?: { history?: Parameters<typeof fileViewerMenuItems>[3]; canPaste: boolean }): ContentMenuEntry[] {
  const { conversation, file } = named;
  const text = menu.pick?.text ?? '';
  // A chat folder's file has a gugu link, at the place the pointer is on; a computer's file is named by its path only.
  const link = file && parseGroupFileLink(menu.place ? placeTarget(file, menu.place) : file.target);
  return fileViewerMenuItems({
    action: 'snapshot', requestId: '', selection: { text }, editable: !!editing,
    ...(editing ? { enabled: { paste: editing.canPaste } } : {}),
    quotable: !!conversation && !!file,
    commentable: !!conversation && !!file && Boolean(text.trim()),
    resourceActions: link ? RESOURCE_ACTIONS.map(({ id }) => ({ id, label: copy.resourceActions[id] })) : undefined,
  }, copy.fileViewerMenu, async (action) => {
    if (action === 'copy') await run.copy(text);
    else if (action === 'select-all' || action === 'undo' || action === 'redo' || action === 'cut' || action === 'paste') await run.edit?.(action);
    else await run.ask({ action, conversation, file: file!, pick: menu.pick, link });
  }, editing?.history, appItems);
}
