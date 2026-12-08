import { describe, expect, it, vi } from 'vitest';

vi.mock('../session-extension-services', () => ({
  appPageProtocol: async () => [{}, { pageProtocolMaintenance: () => false }],
  isSupportedBrowserNavigationUrl: () => true,
  log: { error: vi.fn(), warn: vi.fn() },
  openAppProgramAccess: () => ({ signal: new AbortController().signal, release: vi.fn() }),
}));
vi.mock('./program-resource-lifetime', () => ({ ownProgramResource: () => () => {} }));
vi.mock('../app-pages/live-window-source-changes', () => ({ liveWindowSourcesChanged: vi.fn() }));
vi.mock('./app-page-resources', () => ({ ownAppPageResource: () => () => {} }));

const { SessionAppPages } = await import('./app-session-app-pages');
import type { BridgeCaller } from './app-bridge';

function setup(closePage?: () => Promise<void>) {
  const order: string[] = [];
  const native = {
    projectId: 'project', title: 'Page', url: 'https://example.org/',
    protocol: { send: vi.fn(), onMessage: () => () => {}, onClose: () => () => {}, close: () => { order.push('lease'); } },
    setActive: vi.fn(), release: () => { order.push('release'); },
    ...(closePage ? { closePage: async () => { order.push('page'); await closePage(); } } : {}),
  };
  const pages = new SessionAppPages(() => {}, async () => native as never, error => { throw error; });
  const call = new AbortController();
  const caller = { kind: 'program', pageId: 7, extensionId: 'browser-use', callingSession: 'session', signal: call.signal,
    hear: () => {} } as unknown as BridgeCaller;
  return { pages, caller, call, order, native };
}

describe('choosing the page (API 79)', () => {
  it('passes the named tab of the calling task to the host, and refuses a tab with a url or a malformed tab', async () => {
    const select = vi.fn(async (_input: Record<string, unknown>) => ({
      projectId: 'project', title: 'Page', url: 'https://example.org/',
      protocol: { send: vi.fn(), onMessage: () => () => {}, onClose: () => () => {}, close: () => {} }, setActive: vi.fn(), release: () => {},
    }) as never);
    const pages = new SessionAppPages(() => {}, select, error => { throw error; });
    const caller = { kind: 'program', pageId: 8, extensionId: 'browser-use', callingSession: 'session', signal: new AbortController().signal,
      hear: () => {} } as unknown as BridgeCaller;
    await pages.acquire(caller, { watchId: 'w', tab: 'tab-2' });
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session', tab: 'tab-2' }));
    expect(select.mock.calls[0]![0]).not.toHaveProperty('url');
    await expect(pages.acquire(caller, { watchId: 'x', tab: 'tab-2', url: 'https://example.org/' })).rejects.toThrow('Invalid task page request');
    await expect(pages.acquire(caller, { watchId: 'y', tab: '' })).rejects.toThrow('Invalid task page request');
    expect(select).toHaveBeenCalledTimes(1);
  });
});

describe('task page release', () => {
  it('only hands the lease back by default, leaving the page open', async () => {
    const closePage = vi.fn(async () => {});
    const { pages, caller, order } = setup(closePage);
    const { id } = await pages.acquire(caller, { watchId: 'w' });
    await pages.release(caller, id);
    expect(order).toEqual(['lease', 'release']);
    expect(closePage).not.toHaveBeenCalled();
  });

  it('closes the page itself after releasing the lease when the App asks inside a call', async () => {
    const closePage = vi.fn(async () => {});
    const { pages, caller, order } = setup(closePage);
    const { id } = await pages.acquire(caller, { watchId: 'w' });
    await pages.release(caller, id, true);
    expect(order).toEqual(['lease', 'release', 'page']);
    expect(pages.describeSession('session')).toEqual([]);
  });

  it('refuses to close the page outside a live call, and keeps the lease', async () => {
    const closePage = vi.fn(async () => {});
    const { pages, caller, call } = setup(closePage);
    const { id } = await pages.acquire(caller, { watchId: 'w' });
    call.abort(new Error('call ended'));
    await expect(pages.release(caller, id, true)).rejects.toThrow('call ended');
    expect(closePage).not.toHaveBeenCalled();
  });

  it('says so when the host cannot close a page', async () => {
    const { pages, caller } = setup();
    const { id } = await pages.acquire(caller, { watchId: 'w' });
    await expect(pages.release(caller, id, true)).rejects.toThrow('This host cannot close a task page');
  });
});

describe('task page activity', () => {
  it('keeps the page active for the whole tool call that used it, not only while a command runs', async () => {
    const { pages, caller, call, native } = setup();
    const { id } = await pages.acquire(caller, { watchId: 'w' });
    await pages.send(caller, { id, method: 'Page.navigate', params: { url: 'https://example.org/' } });
    await pages.send(caller, { id, method: 'Runtime.evaluate', params: { expression: '1' } });
    expect(native.setActive.mock.calls).toEqual([[true]]);
    call.abort(new Error('call ended'));
    expect(native.setActive.mock.calls).toEqual([[true], [false]]);
  });
});
