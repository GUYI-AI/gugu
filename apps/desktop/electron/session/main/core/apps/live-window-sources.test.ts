import { afterEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ held: vi.fn(), task: vi.fn(), page: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('../session-extension-services', () => ({ events: { emit: vi.fn() }, nativeSessionScreen: vi.fn() }));
vi.mock('./app-projection-bridge', () => ({ appProjections: { describeSession: () => [{ id: 'app', extensionId: 'demo', size: null }] } }));
vi.mock('./apps-root', () => ({ appsRoot: () => '', appsService: () => ({ get: () => ({ manifest: { name: 'Demo', version: '1' } }) }) }));
vi.mock('./projection-session', () => ({ projectionSessionProject: async () => 'project' }));
vi.mock('./live-window-activity', () => ({ liveWindowActivity: () => 'idle' }));
vi.mock('../browser/held-task-page', () => ({ heldTaskPage: fake.held }));
vi.mock('./session-app-page-host', () => ({ sessionTaskPage: fake.task, sessionAppPageForScreen: fake.page }));

import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../../../../foundation/server/attach-protocol';
import { readLiveWindowSources } from './live-window-sources';
import { watchTaskPageInWindow } from './task-page-window';

const lease = { id: 'page', signal: new AbortController().signal };
const titles = async (inWindow?: boolean) => (await readLiveWindowSources('task', inWindow)).map(source => source.title);

afterEach(() => { windowOverLink(null); vi.clearAllMocks(); });

it('lists and watches the page an App leases from the account process, never asking the window', async () => {
  const window = vi.fn();
  windowOverLink({ taskPage: window });
  fake.held.mockReturnValue(undefined);
  fake.task.mockReturnValue(lease);
  fake.page.mockResolvedValue({ isDestroyed: () => false, state: () => ({ title: 'Leased' }) });

  expect([await titles(), await titles(false)]).toEqual([['Leased', 'Demo'], ['Leased', 'Demo']]);
  expect(await watchTaskPageInWindow('watch', 'task')).toBeNull();
  expect(window).not.toHaveBeenCalled();
});

it('offers a page the window holds to this window only', async () => {
  windowOverLink({ taskPage: vi.fn(async () => 'Held') });
  fake.held.mockReturnValue(lease);
  fake.task.mockReturnValue(lease);

  expect(await titles()).toEqual(['Held', 'Demo']);
  expect(await titles(false)).toEqual(['Demo']);
});

it('keeps the rest of the list when the window refuses or is gone', async () => {
  fake.held.mockReturnValue(lease);
  fake.task.mockReturnValue(lease);
  for (const code of ['window_absent', WINDOW_ACCOUNT_NOT_SHOWN]) {
    windowOverLink({ taskPage: async () => { throw Object.assign(new Error('refused'), { code }); } });
    expect(await titles()).toEqual(['Demo']);
  }
  windowOverLink({ taskPage: async () => { throw new Error('broken'); } });
  await expect(titles()).rejects.toThrow('broken');
});
