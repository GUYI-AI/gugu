import { expect, it, vi } from 'vitest';

vi.mock('../session-extension-services', () => ({
  events: { emit: vi.fn() },
  log: { warn: vi.fn() },
  nativeSessionScreen: vi.fn(),
}));
vi.mock('./live-window-sources', () => ({
  readLiveWindowSources: async () => [{ id: 'page', type: 'task-page' }],
}));
vi.mock('./projection-remote-admit', () => ({ admitRemoteProjection: vi.fn() }));
vi.mock('./session-app-page-host', () => ({
  appSessionAppPages: { describeSession: vi.fn() },
  sessionAppPageForScreen: vi.fn(),
}));

import { nativeSessionScreen } from '../session-extension-services';
import { liveWindowController } from './live-window-controller';
import { appSessionAppPages } from './session-app-page-host';

it('does not connect a task page if its lease ends while loading the connector', async () => {
  const lease = new AbortController();
  const reason = new Error('The task page lease ended');
  const started = Promise.withResolvers<void>();
  const loaded = Promise.withResolvers<Awaited<ReturnType<typeof nativeSessionScreen>>>();
  const connect = vi.fn(async () => ({ receive: vi.fn(), control: vi.fn(), close: vi.fn() }));
  vi.mocked(nativeSessionScreen).mockImplementation(() => {
    started.resolve();
    return loaded.promise;
  });
  vi.mocked(appSessionAppPages.describeSession).mockReturnValue([{ id: 'page', sessionId: 'task', title: 'Page', signal: lease.signal }]);

  const watch = liveWindowController.watchLiveWindow({ watchId: 'task-page', sessionId: 'task', sourceId: 'page' });
  await started.promise;
  lease.abort(reason);
  loaded.resolve(connect);

  const outcome = await watch.catch((error: unknown) => error);
  expect(connect).not.toHaveBeenCalled();
  expect(outcome).toBe(reason);
});
