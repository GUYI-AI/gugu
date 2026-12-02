import { randomUUID } from 'node:crypto';
import { BrowserWindow, clipboard, shell, type App, type ContextMenuParams, type WebContents } from 'electron';
import { showContentContextMenu } from './sessionpage/content-context-menu';
import { isWebLink, linkMenuEntries } from '../src/session/shared/link-menu';
import { hostCopy } from './host-locale-store';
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

/** The link under the pointer in one of the app's own pages: select it (so the menu is visibly about it), or click it. */
function viewerLinkScript(params: Pick<ContextMenuParams, 'x' | 'y'>, offset: { x: number; y: number }, act: 'select' | 'click'): string {
  return `(() => {
    const link=document.elementFromPoint(${params.x - offset.x},${params.y - offset.y})?.closest('a[href]');
    if (!link) return null;
    ${act === 'click' ? 'link.click();' : 'const range=document.createRange();range.selectNodeContents(link);const s=getSelection();s.removeAllRanges();s.addRange(range);'}
    return link.textContent;
  })()`;
}

export function registerFileViewerMenus(app: App, labels: () => FileViewerMenuLabels, report: (error: unknown) => void, acceptsHost: (host: WebContents) => boolean): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('context-menu', (_menuEvent, params) => {
      if (!acceptsHost(contents.hostWebContents ?? contents)) return;
      void showFileViewerMenu(contents, params, labels(), report).catch(report);
    });
  });
}

function createFileViewerLinkMenu(contents: WebContents, params: ContextMenuParams, offset: { x: number; y: number }, report: (error: unknown) => void) {
  const link = isWebLink(params.linkURL) ? params.linkURL : null;
  const linkItems = link ? linkMenuEntries(hostCopy().sessionHost.linkMenu, (action) => {
    if (contents.isDestroyed()) return;
    if (action === 'copy-link') return clipboard.writeText(link);
    if (action === 'open-link-system') return shell.openExternal(link);
    // Gugu's browser: the link's own click, which opens it where that page opens its links.
    return contents.mainFrame.executeJavaScript(viewerLinkScript(params, offset, 'click')).then(() => undefined, report);
  }) : [];
  // @@@link-menu: a right-clicked link in a file or an App page is selected first, so the menu reads as being about it.
  const selectLink = async (context: Context | null) => {
    const text = link && !params.selectionText ? await contents.mainFrame.executeJavaScript(viewerLinkScript(params, offset, 'select')) as string | null : null;
    if (text && context) context.selection = { text };
  };
  return { linkItems, selectLink };
}

function createFileViewerActionRunner(
  contents: WebContents,
  context: Context,
  editing: Awaited<ReturnType<typeof captureEditableContext>>,
  report: (error: unknown) => void,
) {
  return (action: FileViewerMenuAction | 'copy') => {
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
}

async function showFileViewerMenu(contents: WebContents, params: ContextMenuParams, labels: FileViewerMenuLabels, report: (error: unknown) => void): Promise<void> {
  const frame = params.frame;
  if (!frame || contents.isDestroyed()) return;
  const host = contents.hostWebContents ?? contents;
  const window = BrowserWindow.fromWebContents(host);
  // Native browser child views have their own placement origin and use the same editable presenter there.
  if (!window || window.webContents !== host) return;
  const position = { window, x: params.x, y: params.y };
  const offset = contents.hostWebContents
    ? await contents.hostWebContents.mainFrame.executeJavaScript(`(() => { const view=[...document.querySelectorAll('webview')].find(view=>view.getWebContentsId()===${contents.id});return view?.getBoundingClientRect().toJSON(); })()`) as { x: number; y: number } | undefined
    : { x: 0, y: 0 };
  if (!offset) return;
  const { linkItems, selectLink } = createFileViewerLinkMenu(contents, params, offset, report);
  // Only the host window's own previews answer the snapshot: an App page draws its file menu through showContextMenu.
  const context = contents.hostWebContents ? null : await contents.mainFrame.executeJavaScript(viewerContextScript(params, randomUUID(), { text: params.selectionText }, Boolean(frame.parent))) as Context | null;
  if (!context) {
    if (params.isEditable) await showEditableContextMenu(contents, params, position, report, labels);
    else if (linkItems.length && contents.hostWebContents) { await selectLink(null); showContentContextMenu(linkItems, position); }
    return;
  }
  await selectLink(context);
  const editing = params.isEditable ? await captureEditableContext(contents, frame, report) : null;
  if (params.isEditable && !editing) throw new Error('The editable file target is unavailable');
  const run = createFileViewerActionRunner(contents, context, editing, report);
  showContentContextMenu([...linkItems, ...(linkItems.length ? [{ type: 'separator' as const }] : []), ...fileViewerMenuItems(context, labels, run, editing?.editorHistory)], position, editing?.close);
}
