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
  sessionTaskPage: vi.fn(),
  sessionAppPageForScreen: vi.fn(),
}));

import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import { events, nativeSessionScreen } from '../session-extension-services';
import { liveWindowController } from './live-window-controller';
import { answerTaskPageRequest } from './task-page-window';
import { sessionTaskPage } from './session-app-page-host';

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
  windowOverLink({ taskPage: request => { asked.push(request.op === 'call' ? request.method : request.op); return { value: null, events: [], ended: false }; } });
  vi.mocked(sessionTaskPage).mockReturnValue({ id: 'page', signal: new AbortController().signal });
  vi.mocked(nativeSessionScreen).mockClear();
  try {
    await liveWindowController.watchLiveWindow({ watchId: 'held-there', sessionId: 'task', sourceId: 'page' });
    await liveWindowController.sendLiveWindow({ watchId: 'held-there', packet: { type: 'input' } });
    liveWindowController.unwatchLiveWindow('held-there');
    await vi.waitFor(() => expect(asked).toEqual(['open', 'send', 'release']));
    expect(nativeSessionScreen).not.toHaveBeenCalled();
  } finally { windowOverLink(null); }
});

it('keeps what a viewer elsewhere is sent for the account process to fetch', async () => {
  const close = vi.fn();
  let draw: (packet: unknown) => void = () => {};
  vi.mocked(nativeSessionScreen).mockResolvedValue((async (_session: string, _page: unknown, packet: (value: unknown) => void) => {
    draw = packet;
    return { receive: vi.fn(), close, control: vi.fn() };
  }) as never);
  vi.mocked(events.emit).mockClear();

  await answerTaskPageRequest({ op: 'open', id: 'away', what: { sessionId: 'task', elsewhere: { presentation: false } } }, 'account-a');
  const first = answerTaskPageRequest({ op: 'events', id: 'away' }, 'account-a');
  draw('frame');
  expect(await first).toMatchObject({ events: [{ packet: 'frame' }], ended: false });
  const last = answerTaskPageRequest({ op: 'events', id: 'away' }, 'account-a');
  await answerTaskPageRequest({ op: 'release', id: 'away' }, 'account-a');

  expect(await last).toMatchObject({ events: [], ended: true });
  expect(await answerTaskPageRequest({ op: 'events', id: 'away' }, 'account-a')).toMatchObject({ events: [], ended: true });
  expect(events.emit).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it('sends the picture from the window to its own renderer until it is given up', async () => {
  const close = vi.fn(), receive = vi.fn(async () => {});
  let draw: (packet: unknown) => void = () => {};
  vi.mocked(nativeSessionScreen).mockResolvedValue((async (_session: string, _page: unknown, packet: (value: unknown) => void) => {
    draw = packet;
    return { receive, close, control: vi.fn() };
  }) as never);
  vi.mocked(events.emit).mockClear();

  await answerTaskPageRequest({ op: 'open', id: 'window', what: { sessionId: 'task' } }, 'account-a');
  draw('frame');
  await answerTaskPageRequest({ op: 'call', id: 'window', method: 'send', args: 'click' }, 'account-a');
  await answerTaskPageRequest({ op: 'release', id: 'window' }, 'account-a');
  draw('late frame');

  expect(vi.mocked(events.emit).mock.calls.map(call => call[1])).toEqual([{ watchId: 'window', packet: 'frame' }]);
  expect(receive).toHaveBeenCalledExactlyOnceWith('click');
  expect(close).toHaveBeenCalledOnce();
});
