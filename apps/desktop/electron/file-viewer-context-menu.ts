import { randomUUID } from 'node:crypto';
import { BrowserWindow, clipboard, shell, type App, type ContextMenuParams, type WebContents } from 'electron';
import { showContentContextMenu } from './sessionpage/content-context-menu';
import { isWebLink, linkMenuEntries } from '../src/session/shared/link-menu';
import { hostCopy } from './host-locale-store';
import { embedderOf, viewPageHost } from './foundation/view-page-host';
import { captureEditableContext, editingEnabled, showEditableContextMenu } from './sessionpage/editable-context-menu';
import { FILE_VIEWER_ATTRIBUTE, FILE_VIEWER_MENU_EVENT, type FileViewerMenuAction, type FileViewerMenuRequest, type FileViewerMenuLabels, fileViewerMenuItems } from '../src/session/shared/preview/file-viewer-menu';

type Context = FileViewerMenuRequest & { viewerId: string };

/** The host window's own preview under the point (@@@file-content-menu: an App's file menu is `showContextMenu` with `file`). */
function viewerContextScript(params: Pick<ContextMenuParams, 'x' | 'y' | 'isEditable'> & Partial<Pick<ContextMenuParams, 'editFlags'>>, requestId: string, selection: FileViewerMenuRequest['selection'], fromChildFrame = false): string {
  return `(() => {
    const target=document.elementFromPoint(${params.x},${params.y});
    const root=target?.closest('[${FILE_VIEWER_ATTRIBUTE}]');
    if (!root) return null;
    const detail=${JSON.stringify({ action: 'snapshot', requestId, selection, editable: params.isEditable, ...(params.isEditable && params.editFlags ? { enabled: editingEnabled(params.editFlags) } : {}) })};
    if (${fromChildFrame} && target?.matches('iframe[data-html-preview-frame]')) detail.htmlSelectionPoint = { x: ${params.x}, y: ${params.y} };
    root.dispatchEvent(new CustomEvent(${JSON.stringify(FILE_VIEWER_MENU_EVENT)},{detail}));
    return {...detail,viewerId:root.getAttribute('${FILE_VIEWER_ATTRIBUTE}')};
  })()`;
}

function viewerActionScript(context: Context, action: FileViewerMenuAction): string {
  return `(() => {
    const root=[...document.querySelectorAll('[${FILE_VIEWER_ATTRIBUTE}]')].find(e=>e.getAttribute('${FILE_VIEWER_ATTRIBUTE}')===${JSON.stringify(context.viewerId)});
    if (!root) return false;
    root.dispatchEvent(new CustomEvent(${JSON.stringify(FILE_VIEWER_MENU_EVENT)},{detail:${JSON.stringify({ ...context, action })}}));
    return true;
  })()`;
}

/**
 * Whether the menu is the link's under the pointer in one of the app's own pages (@@@menu-target): unless the person picked
 * words beyond it, it is the link's alone, and the word the press selected inside it is dropped.
 */
function viewerLinkScript(params: Pick<ContextMenuParams, 'x' | 'y'>, offset: { x: number; y: number }): string {
  return `(() => {
    const link=document.elementFromPoint(${params.x - offset.x},${params.y - offset.y})?.closest('a[href]');
    if (!link) return false;
    const s=getSelection();if(s.rangeCount&&!s.isCollapsed&&!link.contains(s.getRangeAt(0).commonAncestorContainer))return false;s.removeAllRanges();
    return true;
  })()`;
}

/** The link's rows: its own click opens it where that page opens its links, so no Open row. */
function linkRows(contents: WebContents, link: string | null) {
  return link ? linkMenuEntries(hostCopy().sessionHost.linkMenu, (action) => {
    if (contents.isDestroyed()) return;
    if (action === 'copy-link') return clipboard.writeText(link);
    return shell.openExternal(link);
  }, { clickOpens: true }) : [];
}

async function linkClaims(contents: WebContents, params: Pick<ContextMenuParams, 'x' | 'y' | 'isEditable'>, offset: { x: number; y: number }, link: string | null): Promise<boolean> {
  return Boolean(link) && !params.isEditable && await contents.mainFrame.executeJavaScript(viewerLinkScript(params, offset)) as boolean;
}

/**
 * Where a right click was: in the host window for the menu, and in the page's own CSS pixels less `offset` for what is under
 * it. Electron reports a `<webview>`'s point in its window, and a view's in the view itself.
 */
async function menuPoint(contents: WebContents, host: WebContents, params: ContextMenuParams) {
  const view = viewPageHost(contents);
  if (view) {
    const zoom = host.getZoomFactor(), pageZoom = contents.getZoomFactor();
    return {
      inWindow: { x: view.box.x + params.x / zoom, y: view.box.y + params.y / zoom },
      inPage: { x: params.x / pageZoom, y: params.y / pageZoom, isEditable: params.isEditable },
      offset: { x: 0, y: 0 },
    };
  }
  const offset = contents.hostWebContents
    ? await contents.hostWebContents.mainFrame.executeJavaScript(`(() => { const view=[...document.querySelectorAll('webview')].find(view=>view.getWebContentsId()===${contents.id});return view?.getBoundingClientRect().toJSON(); })()`) as { x: number; y: number } | undefined
    : { x: 0, y: 0 };
  return offset && { inWindow: { x: params.x, y: params.y }, inPage: params, offset };
}

export function registerFileViewerMenus(app: App, labels: () => FileViewerMenuLabels, report: (error: unknown) => void, acceptsHost: (host: WebContents) => boolean): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('context-menu', (_menuEvent, params) => {
      if (!acceptsHost(embedderOf(contents) ?? contents)) return;
      void showFileViewerMenu(contents, params, labels(), report).catch(report);
    });
  });
}

async function showFileViewerMenu(contents: WebContents, params: ContextMenuParams, labels: FileViewerMenuLabels, report: (error: unknown) => void): Promise<void> {
  const frame = params.frame;
  if (!frame || contents.isDestroyed()) return;
  const embedder = embedderOf(contents);
  const host = embedder ?? contents;
  const window = BrowserWindow.fromWebContents(host);
  // Native browser child views have their own placement origin and use the same editable presenter there.
  if (!window || window.webContents !== host) return;
  const point = await menuPoint(contents, host, params);
  if (!point) return;
  const position = { window, ...point.inWindow };
  const link = isWebLink(params.linkURL) ? params.linkURL : null;
  const linkItems = linkRows(contents, link);
  // A link pressed in a file or an App page is the link: its rows only (Chrome, Finder), as in a message.
  if (await linkClaims(contents, point.inPage, point.offset, link)) {
    showContentContextMenu(linkItems, position);
    return;
  }
  // Only the host window's own previews answer the snapshot: an App page draws its file menu through showContextMenu.
  const context = embedder ? null : await contents.mainFrame.executeJavaScript(viewerContextScript(params, randomUUID(), { text: params.selectionText }, Boolean(frame.parent))) as Context | null;
  if (!context) {
    if (params.isEditable) await showEditableContextMenu(contents, params, position, report, labels);
    else if (linkItems.length && embedder) showContentContextMenu(linkItems, position);
    return;
  }
  const editing = params.isEditable ? await captureEditableContext(contents, frame, report) : null;
  if (params.isEditable && !editing) throw new Error('The editable file target is unavailable');
  const run = (action: FileViewerMenuAction | 'copy') => {
    if (contents.isDestroyed()) return;
    const perform = async () => {
      if (action === 'copy') { await clipboard.writeText(context.selection.text); return; }
      // Select All is an editor's, as Undo and Cut are: a reading view has none (one file menu, @@@file-content-menu).
      if (action === 'select-all' || action === 'undo' || action === 'redo' || action === 'cut' || action === 'paste') {
        if (!editing) throw new Error('The editable file target is unavailable');
        await editing.run(action === 'select-all' ? 'selectAll' : action);
        return;
      }
      await contents.mainFrame.executeJavaScript(viewerActionScript(context, action), true);
    };
    return perform().catch(report);
  };
  showContentContextMenu(fileViewerMenuItems(context, labels, run, editing?.editorHistory), position, editing?.close);
}
