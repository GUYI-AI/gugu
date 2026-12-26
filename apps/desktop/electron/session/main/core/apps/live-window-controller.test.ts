import { expect, it, vi } from 'vitest';

vi.mock('../session-extension-services', () => ({
  events: { emit: vi.fn() },
  log: { warn: vi.fn() },
  nativeSessionScreen: vi.fn(),
}));
vi.mock('./live-window-sources', () => ({
  readLiveWindowSources: async () => [{ id: 'page', type: 'task-page' }],
}));
vi.mock('../browser/held-task-page', () => ({ heldTaskPage: vi.fn() }));
vi.mock('./projection-remote-admit', () => ({ admitRemoteProjection: vi.fn() }));
vi.mock('./session-app-page-host', () => ({
  sessionTaskPage: vi.fn(),
  sessionAppPageForScreen: vi.fn(),
}));

import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import { events, nativeSessionScreen } from '../session-extension-services';
import { liveWindowController } from './live-window-controller';
import { answerTaskPageRequest } from './task-page-window';
import { sessionTaskPage } from './session-app-page-host';
import { heldTaskPage } from '../browser/held-task-page';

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
  vi.mocked(sessionTaskPage).mockReturnValue({ id: 'page', signal: lease.signal });

  const watch = liveWindowController.watchLiveWindow({ watchId: 'task-page', sessionId: 'task', sourceId: 'page' });
  await started.promise;
  lease.abort(reason);
  loaded.resolve(connect);

  const outcome = await watch.catch((error: unknown) => error);
  expect(connect).not.toHaveBeenCalled();
  expect(outcome).toBe(reason);
});

it('has the window draw a page the account process does not hold', async () => {
  const asked: string[] = [];
  windowOverLink({ taskPage: request => { asked.push(request.op); return null; } });
  vi.mocked(heldTaskPage).mockReturnValue({ id: 'page', signal: new AbortController().signal });
  vi.mocked(sessionTaskPage).mockReturnValue({ id: 'page', signal: new AbortController().signal });
  vi.mocked(nativeSessionScreen).mockClear();
  try {
    await liveWindowController.watchLiveWindow({ watchId: 'held-there', sessionId: 'task', sourceId: 'page' });
    await liveWindowController.sendLiveWindow({ watchId: 'held-there', packet: { type: 'input' } });
    liveWindowController.unwatchLiveWindow('held-there');
    await vi.waitFor(() => expect(asked).toEqual(['watch', 'send', 'unwatch']));
    expect(nativeSessionScreen).not.toHaveBeenCalled();
  } finally { windowOverLink(null); }
});

it('sends the picture from the window to its own renderer until it is given up', async () => {
  const close = vi.fn(), receive = vi.fn(async () => {});
  let draw: (packet: unknown) => void = () => {};
  vi.mocked(nativeSessionScreen).mockResolvedValue((async (_session: string, _page: unknown, packet: (value: unknown) => void) => {
    draw = packet;
    return { receive, close, control: vi.fn() };
  }) as never);
  vi.mocked(events.emit).mockClear();

  await answerTaskPageRequest({ op: 'watch', watchId: 'window', sessionId: 'task' }, 'account-a');
  draw('frame');
  await answerTaskPageRequest({ op: 'send', watchId: 'window', packet: 'click' }, 'account-a');
  await answerTaskPageRequest({ op: 'unwatch', watchId: 'window' }, 'account-a');
  draw('late frame');

  expect(vi.mocked(events.emit).mock.calls.map(call => call[1])).toEqual([{ watchId: 'window', packet: 'frame' }]);
  expect(receive).toHaveBeenCalledExactlyOnceWith('click');
  expect(close).toHaveBeenCalledOnce();
});
