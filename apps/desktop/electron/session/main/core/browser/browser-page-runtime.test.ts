import { EventEmitter } from 'node:events';
import type { BrowserWindow, WebContentsView } from 'electron';
import { expect, it, vi } from 'vitest';
import { acquireBrowserPage, BrowserPageRuntime } from './browser-page-runtime';

function tab() {
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, setBackgroundThrottling: vi.fn(), close: vi.fn() });
  const shown: boolean[] = [];
  const view = { webContents: contents, setBounds: vi.fn(), setVisible: (visible: boolean) => { shown.push(visible); } };
  const runtime = new BrowserPageRuntime(view as unknown as WebContentsView);
  runtime.moveTo({ isDestroyed: () => false, contentView: { addChildView() {}, removeChildView() {} } } as unknown as BrowserWindow);
  return { contents, shown, runtime };
}
/** The view shown and hidden in one go: what a hidden page needs to paint (@@@hidden-frames). */
const woken = [true, false];

it('wakes a hidden page that is to keep painting, when that begins and after each load', async () => {
  const { contents, shown, runtime } = tab();
  const lease = acquireBrowserPage(contents as never)!;
  await lease.ready;
  shown.length = 0;
  contents.emit('did-frame-navigate');
  expect(shown).toEqual([]);
  lease.setActive(true);
  expect(shown).toEqual(woken);
  shown.length = 0;
  contents.emit('did-frame-navigate');
  expect(shown).toEqual(woken);
  // Shown, it paints by itself.
  runtime.layout({ x: 0, y: 0, width: 800, height: 600 }, true);
  shown.length = 0;
  contents.emit('did-frame-navigate');
  expect(shown).toEqual([]);
  lease.dispose();
});

it('unthrottles again after each load while the page is to keep painting, in a shown view too', async () => {
  const { contents, runtime } = tab();
  const lease = acquireBrowserPage(contents as never)!;
  await lease.ready;
  runtime.layout({ x: 0, y: 0, width: 800, height: 600 }, true);
  contents.emit('did-frame-navigate');
  expect(contents.setBackgroundThrottling).not.toHaveBeenCalled();
  lease.setActive(true);
  contents.setBackgroundThrottling.mockClear();
  contents.emit('did-frame-navigate');
  expect(contents.setBackgroundThrottling.mock.calls).toEqual([[false]]);
  lease.setActive(false);
  contents.setBackgroundThrottling.mockClear();
  contents.emit('did-frame-navigate');
  expect(contents.setBackgroundThrottling).not.toHaveBeenCalled();
  lease.dispose();
});
