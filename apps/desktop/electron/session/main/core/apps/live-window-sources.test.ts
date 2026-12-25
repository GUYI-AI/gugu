import { expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ task: vi.fn(), page: vi.fn() }));
vi.mock('./app-projection-bridge', () => ({ appProjections: { describeSession: () => [{ id: 'app', extensionId: 'demo', size: null }] } }));
vi.mock('./apps-root', () => ({ appsService: () => ({ get: () => ({ manifest: { name: 'Demo', version: '1' } }) }) }));
vi.mock('./projection-session', () => ({ projectionSessionProject: async () => 'project' }));
vi.mock('./live-window-activity', () => ({ liveWindowActivity: () => 'idle' }));
vi.mock('./session-app-page-host', () => ({ sessionTaskPage: fake.task, sessionAppPageForScreen: fake.page }));

import { readLiveWindowSources } from './live-window-sources';

const titles = async () => (await readLiveWindowSources('task')).map(source => source.title);

it('lists the task\'s page ahead of the App pictures while an agent holds it, and only then', async () => {
  fake.task.mockReturnValue(undefined);
  expect(await titles()).toEqual(['Demo']);
  fake.task.mockReturnValue({ id: 'page', signal: new AbortController().signal });
  fake.page.mockResolvedValue({ isDestroyed: () => false, state: () => ({ title: 'Leased' }) });
  expect(await titles()).toEqual(['Leased', 'Demo']);
  fake.page.mockResolvedValue({ isDestroyed: () => true, state: () => ({ title: 'Leased' }) });
  expect(await titles()).toEqual(['Demo']);
});
