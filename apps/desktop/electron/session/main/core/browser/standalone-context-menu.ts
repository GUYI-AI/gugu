import { BrowserWindow, clipboard, webContents } from 'electron';
import { showContentContextMenu } from '@main/core/context-menu/content-context-menu';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { browserOpenInNewTabChannel } from '@shared/events/browserEvents';
import { textContextMenuItems, type TextEditAction } from '@shared/text-context-menu';
import { browserContextMenuItems, openBrowserLinkInSystem, type BrowserMenuContext } from './browser-context-menu';

import { menuHit, type MenuPage } from './standalone-context-menu-hit';

type MenuScreen = {
  state(): { url: string };
  control(input: { action: 'navigate'; url: string } | { action: 'reload' }): unknown;
};

export type StandaloneMenuPoint = { x: number; y: number; windowX: number; windowY: number };

type CapturedContext = BrowserMenuContext & {
  editable: boolean;
  enabled: { undo: boolean; redo: boolean; cut: boolean; copy: boolean; paste: boolean; selectAll: boolean };
};

function snapshotContext(hit: Element | null) {
  if (!hit) return null;
  const doc = hit.ownerDocument;
  function textInput(element: Element) {
    const field = element.closest('input,textarea') as HTMLInputElement | HTMLTextAreaElement | null;
    if (!field) return null;
    return typeof field.selectionStart === 'number' || ['email', 'number', 'password'].includes(field.type) ? field : null;
  }

  const textField = textInput(hit);
  const password = textField?.type === 'password';
  let editable = hit as HTMLElement | null;
  while (editable?.parentElement?.isContentEditable) editable = editable.parentElement;
  const editor = textField && !textField.disabled && !textField.readOnly ? textField
    : editable?.isContentEditable ? editable : null;
  const start = textField?.selectionStart;
  const end = textField?.selectionEnd;
  const direction = textField?.selectionDirection;
  const selection = doc.getSelection();
  const range = !textField && editor && selection?.rangeCount
    && editor.contains(selection.getRangeAt(0).commonAncestorContainer) ? selection.getRangeAt(0).cloneRange() : null;
  const originalSelection = takeSelection();
  const originalEditorValue = textField?.value ?? editor?.innerHTML;
  const selectionText = originalSelection ? 'selected' : '';

  function selectionUnchanged(): boolean {
    if (textField) {
      if (textField.disabled || textField.readOnly || textField.value !== originalEditorValue) return false;
      if (typeof start !== 'number' || typeof end !== 'number') return doc.activeElement === textField;
      return textField.selectionStart === start && textField.selectionEnd === end && textField.selectionDirection === direction;
    }
    if (!editor?.isContentEditable || editor.innerHTML !== originalEditorValue) return false;
    const current = doc.getSelection();
    if (!range) return !current?.rangeCount;
    if (!current?.rangeCount) return false;
    const now = current.getRangeAt(0);
    return now.startContainer === range.startContainer && now.startOffset === range.startOffset
      && now.endContainer === range.endContainer && now.endOffset === range.endOffset;
  }
  function takeSelection(): string {
    if (password) return '';
    if (textField) return typeof start === 'number' && typeof end === 'number' ? textField.value.slice(start, end) : '';
    return editor ? range?.toString() ?? '' : selection?.toString() ?? '';
  }
  const link = hit?.closest('a[href],area[href]') as HTMLAnchorElement | null;
  const image = hit?.closest('img') as HTMLImageElement | null;
  const info: CapturedContext = {
    selectionText, linkURL: link?.href ?? '',
    srcURL: image?.currentSrc || image?.src || '', mediaType: image ? 'image' : '',
    editable: !!editor,
    enabled: { undo: doc.queryCommandEnabled('undo'), redo: doc.queryCommandEnabled('redo'),
      cut: !!selectionText, copy: !!selectionText, paste: !!editor, selectAll: !!editor },
  };
  return {
    info,
    selectedText: () => originalSelection,
    edit(action: 'undo' | 'redo' | 'delete' | 'selectAll' | 'insertText', text?: string) {
      if (!editor?.isConnected || editor.ownerDocument !== doc) return false;
      if ((action === 'delete' || action === 'insertText') && !selectionUnchanged()) return false;
      editor.focus({ preventScroll: true });
      if (textField && typeof start === 'number' && typeof end === 'number') {
        textField.setSelectionRange(start, end, direction ?? undefined);
      } else if (range) {
        const current = doc.getSelection();
        current?.removeAllRanges();
        current?.addRange(range);
      }
      return doc.execCommand(action, false, text);
    },
  };
}

type RemoteResult<T> = { result?: { value?: T; objectId?: string }; exceptionDetails?: unknown };

function validPoint(point: StandaloneMenuPoint): boolean {
  const within = (value: number, max: number) => Number.isFinite(value) && value >= 0 && value <= max;
  return !!point && [point.x, point.y].every(value => within(value, 1))
    && [point.windowX, point.windowY].every(value => within(value, 16384));
}

function menuWindow(sender: number): BrowserWindow | null {
  const source = webContents.fromId(sender);
  const window = source && BrowserWindow.fromWebContents(source);
  return window && !window.isDestroyed() && window.webContents === source ? window : null;
}

export async function showStandaloneBrowserContextMenu(
  sender: number,
  point: StandaloneMenuPoint,
  page: MenuPage,
  screen: MenuScreen,
  browserId: string,
  current: () => boolean,
): Promise<boolean> {
  if (!validPoint(point) || !page.hostCommand || !current()) return false;
  const window = menuWindow(sender);
  if (!window) return false;

  const address = screen.state().url;
  const hit = await menuHit(page, point.x, point.y, snapshotContext.toString()).catch(() => null);
  if (!hit) return false;
  const { send, objectId } = hit;
  const call = async <T>(functionDeclaration: string, values: unknown[] = []) => {
    const reply = await send('Runtime.callFunctionOn', { objectId, functionDeclaration, returnByValue: true,
      arguments: values.map(value => ({ value })) }) as RemoteResult<T>;
    if (reply.exceptionDetails) throw new Error('The browser menu source changed');
    return reply.result?.value;
  };
  const close = () => { void hit.close().catch(() => {}); };
  const stillCurrent = () => current() && !window.isDestroyed() && screen.state().url === address;
  const onCurrentPage = async (run: () => unknown) => {
    if (stillCurrent() && await hit.stillCurrent() && stillCurrent()) await run();
  };

  let opened = false;
  try {
    const info = await call<CapturedContext>('function () { return this.info; }');
    if (!info || !stillCurrent()) return false;
    if (!await hit.stillCurrent() || !stillCurrent()) return false;
    const selectedText = () => call<string>('function () { return this.selectedText(); }');
    const copyFullSelection = () => onCurrentPage(async () => {
      const text = await selectedText();
      if (text && stillCurrent()) await clipboard.writeText(text);
    });
    const edits: TextEditAction[] = ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'];
    const run = (action: TextEditAction) => onCurrentPage(async () => {
      const edit = (command: string, text?: string) => call<boolean>(
        'function (command, text) { return this.edit(command, text); }', [command, text ?? null]);
      if (action === 'copy') {
        await copyFullSelection();
      } else if (action === 'cut') {
        const text = await selectedText();
        if (!text || !stillCurrent()) return;
        await clipboard.writeText(text);
        await onCurrentPage(() => edit('delete'));
      } else if (action === 'paste') {
        const text = await clipboard.readText();
        if (text) await onCurrentPage(() => edit('insertText', text));
      } else {
        await edit(action);
      }
    });
    const actions = Object.fromEntries(edits.map(action => [action, () => run(action)]));
    const items = info.editable
      ? textContextMenuItems({ selectionText: info.selectionText, enabled: info.enabled, actions })
      : browserContextMenuItems(info, {
        copySelection: copyFullSelection,
        open: (url) => onCurrentPage(() => screen.control({ action: 'navigate', url })),
        openTab: (url) => onCurrentPage(() => events.emit(browserOpenInNewTabChannel, { sourceBrowserId: browserId, url })),
        openSystem: (url) => onCurrentPage(() => openBrowserLinkInSystem(url)),
        reload: () => onCurrentPage(() => screen.control({ action: 'reload' })),
      });
    showContentContextMenu(items, { window, x: point.windowX, y: point.windowY }, close);
    opened = true;
    return true;
  } catch {
    log.warn('Could not show the standalone browser context menu');
    return false;
  } finally {
    if (!opened) close();
  }
}
