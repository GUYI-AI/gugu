import type { SelectionPlace } from '../extensions/file-selection';
import type { Hotkey } from '@tanstack/hotkeys';
import type { TextContextMenu } from '../text-context-menu';
import type { ContentMenuEntry } from '../content-context-menu';
import type { RESOURCE_ACTIONS } from '../resource-actions';

/**
 * @@@file-content-menu - one file menu for every file a person reads: the host's own previews and an App's opened file. The host's
 * previews reach it through this attribute and the snapshot event below — an implementation detail of the host's own DOM,
 * never an App's door (main looks for it only in the host window). An App's file comes in through `gugu.showContextMenu`
 * with `file` (app-context-menu.ts), its own rows appended after the host's (`appItems`).
 */
export const FILE_VIEWER_ATTRIBUTE = 'data-gugu-file-viewer';
export { CONTENT_MENU_EVENT as FILE_VIEWER_MENU_EVENT } from '@gugu/session-shared/content-menu';

export interface FileViewerSelection {
  text: string;
  at?: Record<string, string>;
  /** Lines of a code (non-Markdown) file: quoted as they are, fenced. */
  code?: boolean;
}

type FileViewerEditAction = 'undo' | 'redo' | 'cut' | 'paste';
export type FileViewerMenuAction = 'cite-selection' | 'comment-selection' | 'quote-file' | 'select-all' | FileViewerEditAction | (typeof RESOURCE_ACTIONS)[number]['id'];

export interface FileViewerMenuRequest {
  action: 'snapshot' | FileViewerMenuAction;
  requestId: string;
  /** A range or slide can be selected without any text to copy. */
  selection: FileViewerSelection & { places?: SelectionPlace[] };
  editable?: boolean;
  commentable?: boolean;
  /** The selection can be cited into the conversation's draft from this menu (an App's file being edited has no selection menu to do it). */
  citable?: boolean;
  /** Host-window coordinates for a selection in the HTML preview frame. */
  htmlSelectionPoint?: { x: number; y: number };
  enabled?: TextContextMenu['enabled'];
  /** False where the file has no conversation to quote into: no Quote rows. */
  quotable?: boolean;
  resourceActions?: { id: (typeof RESOURCE_ACTIONS)[number]['id']; label: string }[];
}

export interface FileViewerMenuLabels {
  copy: string;
  cite: string;
  comment: string;
  selectAll: string;
  quoteFile: string;
  undo: string;
  redo: string;
  cut: string;
  paste: string;
}

/**
 * A file's menu, as a person reading it wants it (owner 11-29): what is selected — Copy, Cite or Comment —
 * or, with nothing selected, Quote File; an editor's Cut and Paste beside them. The rare rows say `fold` and go under 更多
 * by the one menu rule (content-context-menu.ts @@@content-menu-layout): Undo, Redo, the file's links, Select All. A row that
 * cannot be used is not drawn; an App's own rows (`appItems`) follow as the App gave them.
 */
export function fileViewerMenuItems(context: FileViewerMenuRequest, labels: FileViewerMenuLabels, run: (action: FileViewerMenuAction | 'copy') => void | Promise<void>, history?: TextContextMenu['editorHistory'], appItems: ContentMenuEntry[] = []): ContentMenuEntry[] {
  const hasText = context.selection.text.length > 0;
  const selected = hasText || !!context.selection.places?.length;
  const editing = !!context.editable;
  const can = (action: keyof NonNullable<TextContextMenu['enabled']>) => context.enabled?.[action] !== false;
  const undoable = (action: 'undo' | 'redo') => editing && (history ? history.enabled[action] : can(action));
  const row = (shown: boolean, id: string, label: string, click: () => void | Promise<void>, more: { hotkey?: Hotkey; icon?: 'quote' | 'file' | 'comment' | 'copy'; fold?: true } = {}): ContentMenuEntry[] =>
    shown ? [{ id, label, click, ...more }] : [];
  const quotable = context.quotable !== false;
  return [
    ...row(editing && hasText && can('cut'), 'cut', labels.cut, () => run('cut'), { hotkey: 'Mod+X' }),
    ...row(hasText, 'copy', labels.copy, () => run('copy'), { hotkey: 'Mod+C', icon: 'copy' }),
    ...row(selected && !!context.citable, 'cite-selection', labels.cite, () => run('cite-selection'), { icon: 'quote' }),
    ...row(selected && !!context.commentable, 'comment-selection', labels.comment, () => run('comment-selection'), { icon: 'comment' }),
    ...row(editing && can('paste'), 'paste', labels.paste, () => run('paste'), { hotkey: 'Mod+V' }),
    ...row(quotable && !selected, 'quote-file', labels.quoteFile, () => run('quote-file'), { icon: 'file' }),
    ...row(undoable('undo'), 'undo', labels.undo, history ? history.undo : () => run('undo'), { hotkey: 'Mod+Z', fold: true }),
    ...row(undoable('redo'), 'redo', labels.redo, history ? history.redo : () => run('redo'), { hotkey: 'Mod+Shift+Z', fold: true }),
    ...(context.resourceActions ?? []).map(item => ({ ...item, fold: true as const, click: () => run(item.id) })),
    ...row(editing && can('selectAll'), 'select-all', labels.selectAll, () => run('select-all'), { hotkey: 'Mod+A', fold: true }),
    ...appItems,
  ];
}
