import { afterEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ task: vi.fn(), page: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('../session-extension-services', () => ({ events: { emit: vi.fn() }, nativeSessionScreen: vi.fn() }));
vi.mock('./app-projection-bridge', () => ({ appProjections: { describeSession: () => [{ id: 'app', extensionId: 'demo', size: null }] } }));
vi.mock('./apps-root', () => ({ appsRoot: () => '', appsService: () => ({ get: () => ({ manifest: { name: 'Demo', version: '1' } }) }) }));
vi.mock('./projection-session', () => ({ projectionSessionProject: async () => 'project' }));
vi.mock('./live-window-activity', () => ({ liveWindowActivity: () => 'idle' }));
vi.mock('./session-app-page-host', () => ({ sessionTaskPage: fake.task, sessionAppPageForScreen: fake.page }));

import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../../../../foundation/server/attach-protocol';
import { ProjectionInputFailure } from '../app-pages/projection-input';
import { nativeSessionScreen } from '../session-extension-services';
import { readLiveWindowSources } from './live-window-sources';
import { answerTaskPageRequest, watchTaskPageInWindow, type TaskPageRequest } from './task-page-window';

const lease = { id: 'page', signal: new AbortController().signal };
/** An answer of the window: what it was said since the last, and whether it holds the watch still. */
const said = (events: unknown[], ended = false, value: unknown = null) => ({ value, events, ended });
const titles = async () => (await readLiveWindowSources('task')).map(source => source.title);

afterEach(() => { windowOverLink(null); vi.clearAllMocks(); });

it('lists and watches the page a Gugu server holds itself', async () => {
  fake.task.mockReturnValue(lease);
  fake.page.mockResolvedValue({ isDestroyed: () => false, state: () => ({ title: 'Leased' }) });

  expect(await titles()).toEqual(['Leased', 'Demo']);
  expect(await watchTaskPageInWindow('watch', 'task')).toBeNull();
});

it('asks the window for the title of a page it holds', async () => {
  windowOverLink({ taskPage: vi.fn(async () => 'Held') });
  fake.task.mockReturnValue(lease);

  expect(await titles()).toEqual(['Held', 'Demo']);
});

it('hands a viewer elsewhere what the window draws, until the watch ends', async () => {
  const frame = { type: 'frame', generation: 'g1' }, toolbar = { title: 'Held' };
  const answers = [said([{ state: toolbar }, { packet: frame }]), said([], true)];
  const window = vi.fn(async (request: TaskPageRequest) => request.op === 'events' ? answers.shift() : request.op === 'call' ? said([], false, 'done') : said([]));
  windowOverLink({ taskPage: window });
  fake.task.mockReturnValue(lease);
  const send = vi.fn(), state = vi.fn();

  const viewer = (await watchTaskPageInWindow('away', 'task', { presentation: true, send, state }))!;
  // The window gives the watch up (another account is shown): the viewer is told the picture ended.
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls).toEqual([[frame], [{ type: 'state', generation: 'g1', state: 'closed' }]]);
  expect(state).toHaveBeenCalledExactlyOnceWith(toolbar);
  expect(window).toHaveBeenCalledWith({ op: 'open', id: 'away', what: { sessionId: 'task', elsewhere: { presentation: true } } });
  expect(await viewer.control({ action: 'reload' })).toBe('done');
});

it('keeps the window watch of a viewer elsewhere after a page is gone, and watches with no page held', async () => {
  const gone = { type: 'state', generation: 'g1', state: 'closed' }, next = { type: 'state', generation: 'g2', state: 'connecting' };
  const answers = [said([{ packet: gone }]), said([{ packet: next }])];
  const window = vi.fn(async (request: TaskPageRequest) => request.op === 'events' ? answers.shift() ?? await new Promise<never>(() => {}) : said([]));
  windowOverLink({ taskPage: window });
  fake.task.mockReturnValue(undefined);
  const send = vi.fn();

  const viewer = (await watchTaskPageInWindow('kept', 'task', { presentation: false, send, state: vi.fn() }))!;
  await vi.waitFor(() => expect(send.mock.calls).toEqual([[gone], [next]]));
  expect(window).not.toHaveBeenCalledWith({ op: 'release', id: 'kept' });
  viewer.close();
  await vi.waitFor(() => expect(window).toHaveBeenCalledWith({ op: 'release', id: 'kept' }));
});

it('keeps whether a failed input may have acted, across the window', async () => {
  const receive = vi.fn()
    .mockRejectedValueOnce(new ProjectionInputFailure('after dispatch', true))
    .mockRejectedValueOnce(new Error('stale picture'));
  vi.mocked(nativeSessionScreen).mockResolvedValue(async () => ({ receive, control: vi.fn(), close: vi.fn() }));
  let linked = true;
  // The link carries an answer as JSON, and of a thrown error no more than its message.
  windowOverLink({ taskPage: async request => {
    if (!linked) throw new Error('The window closed its link before it answered');
    try { return JSON.parse(JSON.stringify(await answerTaskPageRequest(request, 'owner'))); }
    catch (error) { throw new Error((error as Error).message); }
  } });
  fake.task.mockReturnValue(lease);
  const viewer = (await watchTaskPageInWindow('failing', 'task'))!;

  await expect(viewer.receive({})).rejects.toMatchObject({ message: 'after dispatch', uncertain: true });
  await expect(viewer.receive({})).rejects.toMatchObject({ message: 'stale picture', uncertain: false });
  await expect(viewer.receive({})).resolves.toBeUndefined();
  linked = false;
  await expect(viewer.receive({})).rejects.toMatchObject({ uncertain: true });
});

it('keeps the rest of the list when the window refuses or is gone', async () => {
  fake.task.mockReturnValue(lease);
  for (const code of ['window_absent', WINDOW_ACCOUNT_NOT_SHOWN]) {
    windowOverLink({ taskPage: async () => { throw Object.assign(new Error('refused'), { code }); } });
    expect(await titles()).toEqual(['Demo']);
  }
  windowOverLink({ taskPage: async () => { throw new Error('broken'); } });
  await expect(titles()).rejects.toThrow('broken');
});
