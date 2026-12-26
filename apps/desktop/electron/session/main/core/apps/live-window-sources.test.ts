import { afterEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ task: vi.fn(), page: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('../session-extension-services', () => ({ events: { emit: vi.fn() }, nativeSessionScreen: vi.fn() }));
vi.mock('./app-projection-bridge', () => ({ appProjections: { describeSession: () => [{ id: 'app', extensionId: 'demo', size: null }] } }));
vi.mock('./apps-root', () => ({ appsRoot: () => '', appsService: () => ({ get: () => ({ manifest: { name: 'Demo', version: '1' } }) }) }));
vi.mock('./projection-session', () => ({ projectionSessionProject: async () => 'project' }));
vi.mock('./live-window-activity', () => ({ liveWindowActivity: () => 'idle' }));
vi.mock('./session-app-page-host', () => ({ sessionTaskPage: fake.task, sessionAppPageForScreen: fake.page }));

import { WINDOW_ACCOUNT_NOT_SHOWN } from '../../../../foundation/server/attach-protocol';
import { readLiveWindowSources } from './live-window-sources';
import { setTaskPageWindow, watchTaskPageInWindow } from './task-page-window';

const lease = { id: 'page', signal: new AbortController().signal };
const titles = async () => (await readLiveWindowSources('task')).map(source => source.title);

afterEach(() => { setTaskPageWindow(null); vi.clearAllMocks(); });

it('lists and watches the page a Gugu server holds itself', async () => {
  fake.task.mockReturnValue(lease);
  fake.page.mockResolvedValue({ isDestroyed: () => false, state: () => ({ title: 'Leased' }) });

  expect(await titles()).toEqual(['Leased', 'Demo']);
  expect(await watchTaskPageInWindow('watch', 'task')).toBeNull();
});

it('asks the window for the title of a page it holds', async () => {
  setTaskPageWindow(vi.fn(async () => 'Held'));
  fake.task.mockReturnValue(lease);

  expect(await titles()).toEqual(['Held', 'Demo']);
});

it('hands a viewer elsewhere what the window draws, until the watch ends', async () => {
  const frame = { type: 'frame', generation: 'g1' }, toolbar = { title: 'Held' };
  const answers: unknown[] = [[{ state: toolbar }, { packet: frame }], null];
  const window = vi.fn(async (request: { op: string }) => request.op === 'next' ? answers.shift() : request.op === 'control' ? 'done' : null);
  setTaskPageWindow(window);
  fake.task.mockReturnValue(lease);
  const send = vi.fn(), state = vi.fn();

  const viewer = (await watchTaskPageInWindow('away', 'task', { presentation: true, send, state }))!;
  await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith(frame));
  expect(state).toHaveBeenCalledExactlyOnceWith(toolbar);
  expect(window).toHaveBeenCalledWith({ op: 'watch', watchId: 'away', sessionId: 'task', elsewhere: { presentation: true } });
  expect(await viewer.control({ action: 'reload' })).toBe('done');
});

it('gives up the window watch of a viewer elsewhere once its page is gone', async () => {
  const gone = { type: 'state', generation: 'g1', state: 'closed' };
  const window = vi.fn(async (request: { op: string }) => request.op === 'next' ? [{ packet: gone }] : null);
  setTaskPageWindow(window);
  fake.task.mockReturnValue(lease);
  const send = vi.fn();

  await watchTaskPageInWindow('ended', 'task', { presentation: false, send, state: vi.fn() });
  await vi.waitFor(() => expect(window).toHaveBeenCalledWith({ op: 'unwatch', watchId: 'ended' }));
  expect(send).toHaveBeenCalledExactlyOnceWith(gone);
});

it('keeps the rest of the list when the window refuses or is gone', async () => {
  fake.task.mockReturnValue(lease);
  for (const code of ['window_absent', WINDOW_ACCOUNT_NOT_SHOWN]) {
    setTaskPageWindow(async () => { throw Object.assign(new Error('refused'), { code }); });
    expect(await titles()).toEqual(['Demo']);
  }
  setTaskPageWindow(async () => { throw new Error('broken'); });
  await expect(titles()).rejects.toThrow('broken');
});
