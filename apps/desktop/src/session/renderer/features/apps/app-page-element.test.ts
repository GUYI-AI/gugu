// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppPageEvent } from '@shared/events/appPageEvents';
import { openAppPage } from './app-page-element';

const h = vi.hoisted(() => ({
  mountPage: vi.fn(async () => ({ success: true as const, webContentsId: 7 })),
  layoutPage: vi.fn(async () => undefined), snapshotPage: vi.fn(async () => ({ dataUrl: null })),
  pageCommand: vi.fn(async () => undefined), setPageZoom: vi.fn(async () => undefined), releasePage: vi.fn(async () => undefined),
  tell: (_event: unknown) => {},
}));
vi.mock('@renderer/lib/ipc', () => ({
  rpc: { extensions: h, browser: { focusHost: vi.fn() } },
  events: { on: (_channel: unknown, listener: (event: unknown) => void) => { h.tell = listener; return () => { h.tell = () => {}; }; } },
}));

let box: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => { box.remove(); vi.unstubAllGlobals(); });

const open = () => openAppPage(box, { partition: 'persist:app', url: 'gugu-ext://app/index.html' });
const pageId = () => box.getAttribute('data-browser-page')!;
const tell = (type: AppPageEvent['type'], detail: Record<string, unknown> = {}) => h.tell({ pageId: pageId(), type, detail });

it('answers as the webview did: its events once its id is known, and reload', async () => {
  const page = open();
  const ready = vi.fn(() => page.element.getWebContentsId());
  const said = vi.fn();
  page.element.addEventListener('dom-ready', ready);
  page.element.addEventListener('ipc-message' as 'dom-ready', said);
  tell('dom-ready'); // before the call that made the page has answered
  expect(ready).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(ready).toHaveReturnedWith(7));
  tell('ipc-message', { channel: 'gugu-page-painted' });
  expect(said.mock.calls[0]![0]).toMatchObject({ channel: 'gugu-page-painted' });
  page.element.reload();
  expect(h.pageCommand).toHaveBeenCalledWith({ pageId: pageId(), command: 'reload' });
  page.close();
  expect(h.releasePage).toHaveBeenCalledExactlyOnceWith(pageId());
});

it('takes the page’s focus as a press on it only when the host lost the keyboard to it', async () => {
  const page = open();
  await vi.waitFor(() => expect(page.element.getWebContentsId()).toBe(7));
  const pressed = vi.fn();
  page.element.addEventListener('pointerdown' as 'dom-ready', pressed);
  const holds = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  tell('focus');
  expect(pressed).not.toHaveBeenCalled();
  expect(document.activeElement).not.toBe(page.element);
  holds.mockReturnValue(false);
  tell('focus');
  expect(pressed).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(page.element);
  holds.mockRestore();
  page.close();
});

it('tells the view the pane’s colour with where to lie, and again when the theme changes under a page at rest', async () => {
  const told = (ground: string) => vi.waitFor(() => expect(h.layoutPage).toHaveBeenLastCalledWith(expect.objectContaining({ ground })));
  box.style.backgroundColor = 'rgb(1, 2, 3)';
  const page = open();
  await told('rgb(1, 2, 3)');
  box.style.backgroundColor = 'rgb(4, 5, 6)';
  document.documentElement.dataset.theme = 'dark';
  await told('rgb(4, 5, 6)');
  page.close();
  delete document.documentElement.dataset.theme;
});
