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
const handlers = new Map<string, (event: { sender: WebContents }, name: unknown) => void>();
beforeEach(() => {
  handlers.clear(); state.owners.clear();
  registerAuxWindowShow({ handle: (channel: string, handler: (event: { sender: WebContents }, name: unknown) => void) => handlers.set(channel, handler) } as unknown as IpcMain);
});

function windowFixture() {
  const webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn(), getURL: () => 'gugu-app://app/index.html' });
  const window = Object.assign(new EventEmitter(), {
    webContents, show: vi.fn(), focus: vi.fn(), restore: vi.fn(), removeMenu: vi.fn(),
    isDestroyed: vi.fn(() => false), isMinimized: vi.fn(() => false),
  });
  state.owners.set(webContents, window);
  return window;
}

it('raises an existing child and restores a minimized child through its native owner', () => {
  const main = windowFixture(), child = windowFixture();
  attachAuxWindows(main as unknown as BrowserWindow, () => '#fff');
  main.webContents.emit('did-create-window', child, { frameName: 'gugu-aux:7' });
  child.isMinimized.mockReturnValue(true);
  handlers.get(AUX_WINDOW_FOCUS)!({ sender: main.webContents as unknown as WebContents }, 'gugu-aux:7');
  expect(child.restore).toHaveBeenCalledOnce();
  expect(child.show).toHaveBeenCalledOnce();
  expect(child.focus).toHaveBeenCalledOnce();
  expect(main.focus).not.toHaveBeenCalled();
});

it('raises the owning main window when its content is already there', () => {
  const main = windowFixture(), child = windowFixture();
  attachAuxWindows(main as unknown as BrowserWindow, () => '#fff');
  main.webContents.emit('did-create-window', child, { frameName: 'gugu-aux:7' });
  handlers.get(AUX_WINDOW_FOCUS)!({ sender: main.webContents as unknown as WebContents }, '');
  expect(main.show).toHaveBeenCalledOnce();
  expect(main.focus).toHaveBeenCalledOnce();
  expect(child.focus).not.toHaveBeenCalled();
});

it('cannot raise another owner’s child, an unknown child, or a closed child', () => {
  const main = windowFixture(), other = windowFixture(), child = windowFixture();
  attachAuxWindows(main as unknown as BrowserWindow, () => '#fff');
  attachAuxWindows(other as unknown as BrowserWindow, () => '#fff');
  main.webContents.emit('did-create-window', child, { frameName: 'gugu-aux:7' });
  const focus = handlers.get(AUX_WINDOW_FOCUS)!;
  focus({ sender: other.webContents as unknown as WebContents }, 'gugu-aux:7');
  focus({ sender: main.webContents as unknown as WebContents }, 'gugu-aux:99');
  child.isDestroyed.mockReturnValue(true);
  focus({ sender: main.webContents as unknown as WebContents }, 'gugu-aux:7');
  expect(child.show).not.toHaveBeenCalled();
  expect(child.focus).not.toHaveBeenCalled();
  expect(() => focus({ sender: main.webContents as unknown as WebContents }, 7)).toThrow('window name');
});
