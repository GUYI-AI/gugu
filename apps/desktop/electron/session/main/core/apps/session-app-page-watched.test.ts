import { expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ pages: {
  find: () => ({ webContents: { isDestroyed: () => false, getTitle: () => 'Example', getURL: () => 'https://example.org/' } }),
  acquireBrowserPage: () => ({ ready: Promise.resolve(), capture: vi.fn(), setActive: vi.fn(), dispose: vi.fn() }),
  leasePageProtocol: () => ({ protocol: {}, cleanup: vi.fn() }),
  browserPagePresentation: () => null, onBrowserPagePresentation: () => () => {}, leaseBrowserPagePresentation: vi.fn(),
} }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('electron', () => ({ app: {}, BrowserWindow: {} }));
vi.mock('../session-extension-services', () => ({ desktopSessionPages: async () => fake.pages,
  sessionEvents: { on: vi.fn() }, projectEvents: { on: vi.fn() } }));
vi.mock('./app-session-app-pages', () => ({ SessionAppPages: class {} }));
vi.mock('./apps-root', () => ({ appsService: vi.fn() }));
vi.mock('../app-pages/bindings', () => ({ appPagePresentation: vi.fn() }));
vi.mock('./task-page-lease-window', () => ({ borrowTaskPageInWindow: vi.fn(), taskPageLeaseWindow: vi.fn() }));
vi.mock('./session-file-payloads', () => ({ readSessionFilePayloads: vi.fn(), sessionFilePayloadSource: vi.fn() }));
vi.mock('../browser/agent-browser-state', () => ({ setAgentBrowserState: vi.fn() }));
vi.mock('../browser/held-task-page', () => ({ heldTaskPage: vi.fn() }));

import { desktopTaskPage } from './session-app-page-host';
import { observeLiveWindowSources } from '../app-pages/live-window-source-changes';

it('tells who watches the task when an App starts working one of its tabs, and not when it stops', async () => {
  const page = await desktopTaskPage('task', 'tab');
  const changed = vi.fn();
  const off = observeLiveWindowSources('task', changed);
  page.setActive(true);
  expect(changed).toHaveBeenCalledTimes(1);
  page.setActive(false);
  expect(changed).toHaveBeenCalledTimes(1);
  off();
});
