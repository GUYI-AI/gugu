/** The page on the other computer takes this tab's size, and is told it again when that computer's picture is back. */
import { runInAction } from 'mobx';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { TabContent } from '@renderer/features/browser/session-app-page-tab-view';
import type { ProjectionHost } from '@/session/app-runtime/projection-source';
import type { ProjectionViewState } from '@/session/app-runtime/projection-view';
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import '@/styles/tokens.css';
import '@renderer/index.css';

const fake = vi.hoisted(() => ({ control: vi.fn(async () => ({})), state: null as ((state: string) => void) | null,
  closed: vi.fn(), watched: vi.fn(), machine: null as unknown as { connection: string } }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', async () => {
  const { observable } = await import('mobx');
  fake.machine = observable({ connection: 'connected' });
  return { remoteHostsStore: { connectionState: () => fake.machine.connection, device: () => ({ label: 'Studio' }) } };
});
vi.mock('@renderer/lib/ipc', async original => ({ ...await original<object>(), events: { on: () => () => {} }, rpc: { browser: {
  watchTaskPage: async () => {}, unwatchTaskPage: async () => {}, sendTaskPage: async () => {}, controlTaskPage: fake.control,
} } }));
vi.mock('@renderer/features/browser/browser-annotations', () => ({ useBrowserAnnotations: () => ({ toolbar: null, overlay: null }) }));
vi.mock('@/session/app-runtime/projection-view', () => ({
  mountProjection: async (host: ProjectionHost, _root: HTMLElement, _key: string, options: { state(state: string): void }) => {
    fake.state = options.state;
    fake.watched();
    await host.projection!.watch({ watchId: 'watch' } as never);
    return { close: async () => { fake.closed(); } };
  },
}));

let root: Root;
let box: HTMLDivElement;
afterEach(() => { root.unmount(); box.remove(); });

it('tells the page its tab\'s size again each time the picture is back', async () => {
  box = document.createElement('div');
  box.style.cssText = 'position: relative; width: 640px; height: 480px';
  document.body.append(box);
  root = createRoot(box);
  const resource = { deviceId: 'device', sessionId: 'task', session: null, setPage: () => {} };
  const props = { host: { resolvedTabs: [{ tabId: 'tab', kind: 'task-page', isActive: true, resource }] } } as unknown as TabContentProps;
  root.render(<TabContent {...props} />);
  const show = (state: ProjectionViewState) => fake.state!(state);
  // The words over the picture say there is none.
  const covered = () => box.textContent !== '';
  // At once, and once more when the tab's box has settled: both are over before the reading that matters.
  await until('the size is told twice', () => fake.control.mock.calls.length >= 2);
  show('live');
  await until('the picture shows', () => !covered());
  // That computer goes, and is back.
  show('closed');
  await until('the picture is gone', covered);
  fake.control.mockClear();
  show('live');
  await until('the size is told again', () => fake.control.mock.calls.length > 0);
  expect(fake.control).toHaveBeenLastCalledWith({ watchId: 'watch',
    control: { action: 'resize', width: 640, height: 480, scale: expect.any(Number) } });
});

it('takes the picture down when the machine is lost, says so, and watches again when it is back', async () => {
  box = document.createElement('div');
  box.style.cssText = 'position: relative; width: 640px; height: 480px';
  document.body.append(box);
  root = createRoot(box);
  fake.watched.mockClear(); fake.closed.mockClear();
  const resource = { deviceId: 'device', sessionId: 'task', session: null, setPage: () => {} };
  const props = { host: { resolvedTabs: [{ tabId: 'tab', kind: 'task-page', isActive: true, resource }] } } as unknown as TabContentProps;
  root.render(<TabContent {...props} />);
  await until('the page is watched', () => fake.watched.mock.calls.length === 1);
  fake.state!('live');
  await until('the picture shows', () => box.textContent === '');
  // Nothing comes from a machine that has gone: the state stays 'live'.
  runInAction(() => { fake.machine.connection = 'reconnecting'; });
  await until('the watch is closed', () => fake.closed.mock.calls.length === 1);
  await until('the tab names the machine', () => box.textContent!.includes('Studio'));
  runInAction(() => { fake.machine.connection = 'connected'; });
  await until('the page is watched again', () => fake.watched.mock.calls.length === 2);
});
