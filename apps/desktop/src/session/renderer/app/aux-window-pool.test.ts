// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AUX_WINDOW_SHOW } from '@shared/aux-window';
import { AuxWindowHost } from './aux-window-host';
import { auxWindows } from './aux-windows';

// Exercise the real host, store, reveal and spare pool without opening native windows or loading other panes.
const { invoke, ipc } = vi.hoisted(() => ({ invoke: vi.fn(async () => undefined), ipc: vi.fn() }));
vi.mock('@/platform/desktopIpc', () => ({ desktopIpc: ipc }));
vi.mock('@/lib/guest-press', () => ({ installGuestPress: () => () => {} }));
vi.mock('@renderer/lib/aux-document', () => ({ bridgeHotkeys: () => () => {}, mirrorDocument: () => () => {} }));
vi.mock('./aux-window-chrome', () => ({ auxLeadingReserve: () => 0 }));
vi.mock('./screen-layout-actions', () => ({}));
vi.mock('./aux-conversation-page', () => ({}));
vi.mock('@renderer/features/apps/app-mark', () => ({}));
vi.mock('@renderer/features/apps/app-surface-store', () => ({}));
vi.mock('@renderer/features/apps/app-shared-slot', () => ({}));
vi.mock('@renderer/features/apps/app-view-store', () => ({}));
vi.mock('@renderer/features/apps/installed-apps', () => ({}));
vi.mock('@renderer/features/apps/app-tab-provider', () => ({}));
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({}));
vi.mock('@renderer/features/sessions/view', () => ({}));
vi.mock('@renderer/features/sessions/view/window-tab-pane', () => ({}));
vi.mock('@renderer/features/tabs/tab-bar', () => ({}));
vi.mock('@renderer/features/tabs/tab-bar/tab-chip', () => ({}));
vi.mock('@renderer/lib/components/titlebar/shell-titlebar', () => ({}));
vi.mock('@renderer/lib/ui/read-failed-line', () => ({}));
vi.mock('@/lib/chatSummariesBridge', () => ({}));
vi.mock('@/lib/userFacingError', () => ({}));
vi.mock('@/components/ui/Unknown', () => ({}));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn() } }));

let root: Root;
function add() {
  let id = '';
  act(() => { id = auxWindows.add({ kind: 'image', title: 'photo', onClosed() {} }); });
  return id;
}
const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  ipc.mockReturnValue({ invoke });
  vi.spyOn(window, 'open').mockImplementation(() => {
    const child = Object.assign(new EventTarget(), {
      document: document.implementation.createHTMLDocument(), closed: false, focus: vi.fn(),
      close() { this.closed = true; }, requestAnimationFrame: window.requestAnimationFrame.bind(window),
    });
    return child as unknown as Window;
  });
  root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(AuxWindowHost)));
});
afterEach(() => {
  act(() => root.unmount());
  for (const id of auxWindows.windows.keys()) { auxWindows.remove(id); auxWindows.closed(id); }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('warms on the first main paint, then only after a slow child is revealed', async () => {
  expect(window.open).not.toHaveBeenCalled();
  await tick(32);
  expect(window.open).toHaveBeenCalledTimes(1);
  const id = add();
  await tick(900);
  expect(window.open).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalled();
  act(() => auxWindows.markDrawn(id));
  await tick(16);
  expect(invoke).not.toHaveBeenCalled();
  await tick(48);
  expect(invoke).toHaveBeenCalledWith(AUX_WINDOW_SHOW, expect.any(String));
  expect(window.open).toHaveBeenCalledTimes(2);
});

it('holds the first spare through concurrent opens until the last reveal, including the 1500ms bound', async () => {
  const first = add();
  add();
  act(() => auxWindows.markDrawn(first));
  await tick(1499);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(window.open).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(invoke).toHaveBeenCalledTimes(2);
  await tick(50);
  expect(window.open).toHaveBeenCalledTimes(3);
});

it('releases a cancelled draw and cancels a pending refill on host teardown', async () => {
  const id = add();
  await tick(32);
  await act(async () => { auxWindows.remove(id); });
  await tick(48);
  expect(window.open).toHaveBeenCalledTimes(2);
  add();
  act(() => root.render(null));
  await tick(3000);
  expect(window.open).toHaveBeenCalledTimes(2);
  expect(invoke).not.toHaveBeenCalledWith(AUX_WINDOW_SHOW, expect.anything());
});

it('never creates another spare at 600ms while the borrowed one is still drawing', async () => {
  await tick(2600);
  expect(window.open).toHaveBeenCalledTimes(1);
  const id = add();
  await tick(601);
  expect(window.open).toHaveBeenCalledTimes(1);
  act(() => auxWindows.markDrawn(id));
  await tick(64);
  expect(window.open).toHaveBeenCalledTimes(2);
});
