import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
import { borrowDebugger } from './page-debugger';
import { createPageProtocol, type LeasablePage } from './page-protocol';

/** A page as far as a driver needs it, with a debugger that tells of its own end. */
function fakePage() {
  let attached = false;
  const debuggerApi = Object.assign(new EventEmitter(), {
    isAttached: () => attached, attach: () => { attached = true; }, detach: () => { attached = false; debuggerApi.emit('detach', {}, 'detached'); },
    sendCommand: vi.fn(async () => ({})),
  });
  const page = Object.assign(new EventEmitter(), { debugger: debuggerApi, isDestroyed: () => false, getTitle: () => '',
    getURL: () => 'https://example.org/', isLoading: () => false, isLoadingMainFrame: () => false,
    navigationHistory: { getAllEntries: () => [], getActiveIndex: () => 0, removeEntryAtIndex: () => true } });
  return { debuggerApi, page: page as unknown as LeasablePage };
}

it('gives a driver the page a viewer had borrowed: the borrowed attachment ending ends nothing of the driver\'s', async () => {
  const { page, debuggerApi } = fakePage();
  borrowDebugger(debuggerApi);
  const driver = createPageProtocol(page), closed = vi.fn();
  driver.onClose(closed);
  await driver.send('Page.enable');
  expect(closed).not.toHaveBeenCalled();
  expect(driver.attached).toBe(true);
  // Its own attachment ending still closes it.
  debuggerApi.detach();
  expect(closed).toHaveBeenCalledOnce();
});

it('keeps a viewer\'s pictures from the driver, which asked for none', async () => {
  const { page, debuggerApi } = fakePage();
  const driver = createPageProtocol(page), heard: string[] = [];
  driver.onMessage(method => { heard.push(method); });
  await driver.send('Page.enable');
  for (const method of ['Page.screencastFrame', 'Page.screencastVisibilityChanged', 'Page.loadEventFired']) debuggerApi.emit('message', {}, method, {});
  expect(heard).toEqual(['Page.loadEventFired']);
  driver.close();
});
