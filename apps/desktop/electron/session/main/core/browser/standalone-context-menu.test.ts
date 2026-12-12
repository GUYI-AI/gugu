import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentMenuEntry } from '@shared/content-context-menu';
import { browserContextMenuItems } from './browser-context-menu';
import { showStandaloneBrowserContextMenu } from './standalone-context-menu';

const mocks = vi.hoisted(() => ({
  writeText: vi.fn<(text: string) => Promise<void>>(), show: vi.fn<(items: ContentMenuEntry[], position: unknown, close: () => void) => void>(),
  emit: vi.fn(), external: vi.fn(), window: { isDestroyed: () => false, webContents: {} },
}));

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => mocks.window },
  webContents: { fromId: () => mocks.window.webContents },
  clipboard: { writeText: mocks.writeText }, shell: { openExternal: mocks.external },
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('@main/lib/events', () => ({ events: { emit: mocks.emit } }));
vi.mock('@main/core/context-menu/content-context-menu', () => ({ showContentContextMenu: mocks.show }));
vi.mock('@main/core/host-copy', () => ({ sessionHostCopy: () => ({
  linkMenu: { openInApp: '在咕咕浏览器中打开', openInSystem: '在系统浏览器中打开', copyLink: '复制链接' },
}) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.writeText.mockResolvedValue(undefined);
});

const address = 'https://outer.test/';
const point = { x: 0.5, y: 0.5, windowX: 100, windowY: 200 };
const context = { selectionText: '', linkURL: '', mediaType: '', srcURL: '' };
function action(items: ContentMenuEntry[], id: string) {
  const item = items.find(entry => 'id' in entry && entry.id === id);
  if (!item || !('click' in item)) throw new Error(`Missing menu action ${id}`);
  return item.click;
}

describe('the shared browser context menu', () => {
  it('matches the localized link rows, retains image actions, and gives blank space no dead link items', async () => {
    const handlers = { open: vi.fn(), openTab: vi.fn(), openSystem: vi.fn(), reload: vi.fn() };
    const items = browserContextMenuItems({ ...context, linkURL: address }, handlers);
    expect(items).toMatchObject([
      { id: 'open-link', label: '在咕咕浏览器中打开' }, { id: 'open-link-system', label: '在系统浏览器中打开' },
      { id: 'copy-link', label: '复制链接' }, { type: 'separator' }, { id: 'reload' },
    ]);
    await action(items, 'open-link')?.();
    await action(items, 'open-link-system')?.();
    await action(items, 'copy-link')?.();
    expect(handlers.openTab).toHaveBeenCalledExactlyOnceWith(address);
    expect(handlers.openSystem).toHaveBeenCalledExactlyOnceWith(address);
    expect(mocks.writeText).toHaveBeenCalledExactlyOnceWith(address);
    expect(browserContextMenuItems({ ...context, mediaType: 'image', srcURL: address + 'image.png' }, handlers)).toMatchObject([
      { label: 'Copy Image URL' }, { label: 'Open Image' }, { label: 'Open Image in New Tab' }, { type: 'separator' }, { id: 'reload' },
    ]);
    expect(browserContextMenuItems(context, handlers)).toEqual([{ id: 'reload', label: 'Reload', click: handlers.reload }]);
  });
});

function frameReply(id: string) { return { frameTree: { frame: { id, loaderId: `doc-${id}` } } }; }
function viewportReply(size: number) { return { cssVisualViewport: { clientWidth: size, clientHeight: size } }; }

function frameFixture(selection: string, crossOrigin: boolean) {
  const edit = vi.fn();
  const child = vi.fn(async (method: string, params: Record<string, unknown>) => {
    switch (method) {
      case 'Page.getFrameTree': return frameReply('inner');
      case 'Page.getLayoutMetrics': return viewportReply(200);
      case 'DOM.getNodeForLocation': return { backendNodeId: 37, frameId: 'inner' };
      case 'DOM.describeNode': return { node: { localName: 'textarea' } };
      case 'Page.createIsolatedWorld': return { executionContextId: 9 };
      case 'DOM.resolveNode': return { object: { objectId: 'textNode' } };
      case 'Runtime.callFunctionOn': {
        const expression = String(params.functionDeclaration);
        if (expression.includes('this.info')) return { result: { value: { ...context,
          selectionText: selection.slice(0, 64 * 1024), editable: true,
          enabled: { cut: true, copy: true, paste: true, undo: false, redo: false, selectAll: true },
        } } };
        if (expression.includes('this.selectedText')) return { result: { value: selection } };
        if (expression.includes('this.edit')) { edit(params.arguments); return { result: { value: true } }; }
        return { result: { objectId: 'selection' } };
      }
      default: return {};
    }
  });
  const root = vi.fn(async (method: string) => {
    switch (method) {
      case 'Page.getFrameTree': return frameReply('outer');
      case 'Page.getLayoutMetrics': return viewportReply(1000);
      case 'DOM.getNodeForLocation': return { backendNodeId: 7, frameId: 'outer' };
      case 'DOM.describeNode': return { node: { localName: 'iframe', frameId: 'inner', documentURL: 'https://other-origin.test/' } };
      case 'DOM.getBoxModel': return { model: { content: [400, 400, 600, 400, 600, 600, 400, 600] } };
      default: return {};
    }
  });
  const close = vi.fn(async () => {});
  const hostFrame = vi.fn(async () => ({ send: child, close }));
  const page = { hostCommand: crossOrigin ? root : child, hostFrame };
  const open = () => showStandaloneBrowserContextMenu(1, point, page, { state: () => ({ url: address }), control: vi.fn() }, 'test-browser', () => true);
  return { child, close, edit, hostFrame, open, root };
}

describe('standalone editing uses the hit document and an atomic clipboard-first cut', () => {
  it.each(['a'.repeat(73_000), '跨🙂'.repeat(25_000)])('cuts the entire selection (%#)', async selection => {
    const f = frameFixture(selection, false);
    expect(await f.open()).toBe(true);
    await action(mocks.show.mock.calls[0]![0], 'cut')?.();
    expect(mocks.writeText).toHaveBeenCalledExactlyOnceWith(selection);
    expect(f.edit).toHaveBeenCalledExactlyOnceWith([{ value: 'delete' }, { value: null }]);
    expect(mocks.writeText.mock.invocationCallOrder[0]).toBeLessThan(f.edit.mock.invocationCallOrder[0]!);
  });

  it('does not edit when writing the clipboard fails', async () => {
    const f = frameFixture('text must survive', false);
    mocks.writeText.mockRejectedValueOnce(new Error('clipboard denied'));
    expect(await f.open()).toBe(true);
    await expect(action(mocks.show.mock.calls[0]![0], 'cut')?.()).rejects.toThrow('clipboard denied');
    expect(f.edit).not.toHaveBeenCalled();
  });

  it('enters a cross-origin Chromium frame and edits the field in that frame, not the main document', async () => {
    const f = frameFixture('cross-origin field', true);
    expect(await f.open()).toBe(true);
    expect(f.hostFrame).toHaveBeenCalledExactlyOnceWith('inner');
    expect(f.child).toHaveBeenCalledWith('Page.createIsolatedWorld', { frameId: 'inner', worldName: 'gugu:browser-context-menu' });
    await action(mocks.show.mock.calls[0]![0], 'cut')?.();
    expect(f.edit).toHaveBeenCalledOnce();
    expect(f.root).not.toHaveBeenCalledWith('Runtime.callFunctionOn', expect.anything());
    mocks.show.mock.calls[0]![2]();
    await vi.waitFor(() => expect(f.close).toHaveBeenCalledOnce());
  });
});
