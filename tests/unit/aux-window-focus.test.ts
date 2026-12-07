import { fromIpc } from '@gugu/core/shared/ipcError';
import { EventEmitter } from 'node:events';
import type { BrowserWindow, IpcMain, WebContents } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';
import { AUX_WINDOW_FOCUS } from '../../apps/desktop/src/session/shared/aux-window';

const state = vi.hoisted(() => ({ owners: new Map<unknown, unknown>() }));
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: (sender: unknown) => state.owners.get(sender) }, shell: {} }));
vi.mock('../../apps/desktop/electron/devtools-lock', () => ({ hardenWebPreferences: (options: unknown) => options }));
vi.mock('../../apps/desktop/electron/build-tag-window', () => ({ openBuildTagLayer: vi.fn() }));
vi.mock('../../apps/desktop/electron/host-layer', () => ({ openHostLayer: vi.fn() }));
vi.mock('../../apps/desktop/electron/window-layers', () => ({ serveWindowLayers: vi.fn(), windowLayerOptions: vi.fn(), windowLayerResponse: vi.fn() }));
vi.mock('../../apps/desktop/electron/tab-history-swipe', () => ({ attachTabHistorySwipe: vi.fn() }));
vi.mock('../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ warn: vi.fn() }) }));

const { attachAuxWindows, registerAuxWindowShow } = await import('../../apps/desktop/electron/aux-window');
const handlers = new Map<string, (event: { sender: WebContents }, name: unknown) => Promise<void> | void>();
beforeEach(() => {
  handlers.clear(); state.owners.clear();
  registerAuxWindowShow({ handle: (channel: string, handler: (event: { sender: WebContents }, name: unknown) => Promise<void> | void) => handlers.set(channel, (event, name) => fromIpc(Promise.resolve(handler(event, name)))) } as unknown as IpcMain);
});

function onPlatform(platform: NodeJS.Platform) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...real, value: platform });
  return () => Object.defineProperty(process, 'platform', real);
}

function windowFixture() {
  const webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn(), getURL: () => 'gugu-app://app/index.html', executeJavaScript: vi.fn(async () => true) });
  const window = Object.assign(new EventEmitter(), {
    webContents, show: vi.fn(), focus: vi.fn(), restore: vi.fn(), removeMenu: vi.fn(), setOpacity: vi.fn(),
    isDestroyed: vi.fn(() => false), isMinimized: vi.fn(() => false), isVisible: vi.fn(() => true),
  });
  state.owners.set(webContents, window);
  return window;
}

it('raises an existing child and restores a minimized child through its native owner', async () => {
  const main = windowFixture(), child = windowFixture();
  attachAuxWindows(main as unknown as BrowserWindow, () => '#fff');
  main.webContents.emit('did-create-window', child, { frameName: 'gugu-aux:7' });
  child.isMinimized.mockReturnValue(true);
  await handlers.get(AUX_WINDOW_FOCUS)!({ sender: main.webContents as unknown as WebContents }, 'gugu-aux:7');
  expect(child.restore).toHaveBeenCalledOnce();
  expect(child.show).toHaveBeenCalledOnce();
  expect(child.focus).toHaveBeenCalledOnce();
  expect(main.focus).not.toHaveBeenCalled();
});

it('on Windows reveals a child not on screen yet transparent until it has drawn, then focuses it', async () => {
  const restore = onPlatform('win32');
  const main = windowFixture(), child = windowFixture();
  attachAuxWindows(main as unknown as BrowserWindow, () => '#fff');
  main.webContents.emit('did-create-window', child, { frameName: 'gugu-aux:7' });
  child.isVisible.mockReturnValue(false);
  await handlers.get(AUX_WINDOW_FOCUS)!({ sender: main.webContents as unknown as WebContents }, 'gugu-aux:7');
  expect(child.setOpacity.mock.calls).toEqual([[0], [1]]);
  expect(child.show.mock.invocationCallOrder[0]).toBeLessThan(child.webContents.executeJavaScript.mock.invocationCallOrder[0]!);
  expect(child.webContents.executeJavaScript.mock.invocationCallOrder[0]).toBeLessThan(child.setOpacity.mock.invocationCallOrder[1]!);
  expect(child.focus).toHaveBeenCalledOnce();
  restore();
});

it('elsewhere just shows a child not on screen yet', async () => {
  const restore = onPlatform('darwin');
  const main = windowFixture(), child = windowFixture();
  attachAuxWindows(main as unknown as BrowserWindow, () => '#fff');
  main.webContents.emit('did-create-window', child, { frameName: 'gugu-aux:7' });
  child.isVisible.mockReturnValue(false);
  await handlers.get(AUX_WINDOW_FOCUS)!({ sender: main.webContents as unknown as WebContents }, 'gugu-aux:7');
  expect(child.setOpacity).not.toHaveBeenCalled();
  expect(child.show).toHaveBeenCalledOnce();
  expect(child.focus).toHaveBeenCalledOnce();
  restore();
});

it('raises the owning main window when its content is already there', async () => {
  const main = windowFixture(), child = windowFixture();
  attachAuxWindows(main as unknown as BrowserWindow, () => '#fff');
  main.webContents.emit('did-create-window', child, { frameName: 'gugu-aux:7' });
  await handlers.get(AUX_WINDOW_FOCUS)!({ sender: main.webContents as unknown as WebContents }, '');
  expect(main.show).toHaveBeenCalledOnce();
  expect(main.focus).toHaveBeenCalledOnce();
  expect(child.focus).not.toHaveBeenCalled();
});

it('cannot raise another owner’s child, an unknown child, or a closed child', async () => {
  const main = windowFixture(), other = windowFixture(), child = windowFixture();
  attachAuxWindows(main as unknown as BrowserWindow, () => '#fff');
  attachAuxWindows(other as unknown as BrowserWindow, () => '#fff');
  main.webContents.emit('did-create-window', child, { frameName: 'gugu-aux:7' });
  const focus = handlers.get(AUX_WINDOW_FOCUS)!;
  await focus({ sender: other.webContents as unknown as WebContents }, 'gugu-aux:7');
  await focus({ sender: main.webContents as unknown as WebContents }, 'gugu-aux:99');
  child.isDestroyed.mockReturnValue(true);
  await focus({ sender: main.webContents as unknown as WebContents }, 'gugu-aux:7');
  expect(child.show).not.toHaveBeenCalled();
  expect(child.focus).not.toHaveBeenCalled();
  await expect(focus({ sender: main.webContents as unknown as WebContents }, 7)).rejects.toThrow('window name');
});
