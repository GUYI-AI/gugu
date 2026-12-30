import { addFolderFileActions, folderFileActions } from './folder-file-actions';
import { viewPageHost } from '../../../../foundation/view-page-host';
import { BrowserWindow, clipboard, webContents } from 'electron';
import { hostCopy } from '../../../../foundation/host-locale-store';
import { APP_FILE_MENU_METHOD, appFileMenuItems, appMenuEntries, type AppFileMenu, type appContextMenuOf } from '@shared/extensions/app-context-menu';
import type { FileReference } from '@shared/extensions/file-selection';
import type { AnnotationConversation } from '@shared/browser-annotation';
import { appContentMenu, appEditableContext, log } from '../session-extension-services';

/** What the bridge knows of the file an App's menu is about (API 68): where its quotes go and the name it is read by. */
interface AppFileMenuTarget {
  conversation: AnnotationConversation | null;
  file: FileReference | null;
  embedderId: number | null;
  /** A working copy's file on this computer: its path, resolved and read-checked for the page (`appFileHerePath`). */
  local?: string | null;
}

/**
 * Show an App's actions in the host's shared content menu, at the App-local point. With a file (@@@file-content-menu), the host's
 * file menu is the menu and the App's rows follow it: the host's rows run here and answer the App null, as a closed menu.
 */
export async function showAppContextMenu(pageId: number, menu: ReturnType<typeof appContextMenuOf>, target?: AppFileMenuTarget): Promise<string | null> {
  const file: AppFileMenu | undefined = target && menu.file;
  const [captureEditableContext, showContentContextMenu] = await Promise.all([appEditableContext(), appContentMenu()]);
  const page = webContents.fromId(pageId);
  if (!page || page.isDestroyed()) throw new Error('App menu page is unavailable');
  const view = viewPageHost(page);
  const host = view?.host ?? page.hostWebContents;
  const window = host ? BrowserWindow.fromWebContents(host) : null;
  if (!host || !window) throw new Error('App menu host window is unavailable');
  const offset = view?.box ?? await host.mainFrame.executeJavaScript(`(() => {
    const view=[...document.querySelectorAll('webview')].find(view=>view.getWebContentsId()===${pageId});
    return view?.getBoundingClientRect().toJSON();
  })()`) as { x: number; y: number } | undefined;
  if (!offset) throw new Error('App menu page is no longer attached');
  // The page's focused editor, read before the menu takes the focus, when the menu is on it (a reading beside it keeps the
  // editor's focus): its Undo, Cut and Paste are the host's to do.
  const desktopTarget = !file?.row ? null : target?.local ? { local: target.local } : target?.file ? { link: target.file.target } : null;
  const desktop = desktopTarget ? await folderFileActions(desktopTarget, host.id).catch((error: unknown) => {
    log.warn({ error }, 'Could not look up system file actions');
    return [];
  }) : [];
  const onEditor = file && !file.row ? await page.mainFrame.executeJavaScript(`(() => {
    let focused=document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused=focused.shadowRoot.activeElement;
    const at=document.elementFromPoint(${menu.x},${menu.y});
    return !!(focused && at && focused !== document.body && focused.contains(at));
  })()`) as boolean : false;
  const editing = onEditor ? await captureEditableContext(page, page.mainFrame, error => log.warn({ error: String(error) }, 'App file menu editor was not released')) : null;
  const canPaste = editing ? (await clipboard.read()).length > 0 : false;
  return new Promise(resolve => {
    // A pick is the person's gesture on the page, as a command is (`invokeExtensionCommand`): what needs one — the
    // clipboard, compose, a picker — works from what the page does with it.
    const appItems = appMenuEntries(menu.items, id => resolve(page.executeJavaScript('0', true).then(() => id)));
    // The host's rows answer the App null, as the menu closing does.
    const items = file?.row ? addFolderFileActions(appItems, desktop) : file && target ? appFileMenuItems(file, target, hostCopy(), {
      copy: (text) => clipboard.writeText(text),
      ask: async (ask) => (await import('./app-bridge-relay')).invokeInEmbedder(target.embedderId, APP_FILE_MENU_METHOD, { ...ask, pageId, x: menu.x, y: menu.y }),
      edit: (action) => editing?.run(action === 'select-all' ? 'selectAll' : action),
    }, appItems, editing ? { history: editing.editorHistory, canPaste } : undefined) : appItems;
    showContentContextMenu(items, { window, x: offset.x + menu.x, y: offset.y + menu.y }, () => { editing?.close(); resolve(null); });
  });
}
