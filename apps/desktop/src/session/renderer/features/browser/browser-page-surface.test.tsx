// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clickElement, createReactHarness } from '../../../../../../../tests/support/testHarness';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import type { StandaloneSurfaceState } from './standalone-browser-surface-lifetime';

/** The tab's page lifetime, played by the test: which address each mount asked for, and its state store. */
const lifetimes = vi.hoisted(() => [] as Array<{ initialUrl: string; changes: { publish(value: unknown): void; notify(): void; get(): StandaloneSurfaceState } }>);
vi.mock('./standalone-browser-surface-lifetime', async (importOriginal) => ({
  ...await importOriginal<typeof import('./standalone-browser-surface-lifetime')>(),
  mountStandaloneBrowserSurface: (options: (typeof lifetimes)[number]) => {
    lifetimes.push(options);
    return { setVisible: () => {}, close: () => {} };
  },
}));
vi.mock('@renderer/lib/ipc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@renderer/lib/ipc')>(),
  rpc: { browser: { setActiveBrowser: vi.fn() } },
  events: { on: () => () => undefined, emit: () => undefined },
}));
vi.mock('../settings/components/BrowserKernelSettingsConnected', () => ({ BrowserKernelSettingsConnected: () => null }));

import { BrowserPageSurface } from './browser-page-surface';

let harness: ReturnType<typeof createReactHarness>;
beforeEach(() => { harness = createReactHarness(); });
afterEach(() => { harness.cleanup(); lifetimes.length = 0; });

it('says the page crashed, and reopens it through a new mount at the address it was at', async () => {
  const attention = vi.fn();
  await harness.render(<BrowserPageSurface browserId="b" partition="persist:gugu-browser-profile" initialUrl="https://start.test/"
    visible onHandle={() => {}} onAttention={attention} />);
  expect(lifetimes.map(mount => mount.initialUrl)).toEqual(['https://start.test/']);

  await act(async () => {
    const { changes } = lifetimes[0]!;
    changes.publish({ ...changes.get(), state: 'closed', crashed: { url: 'https://start.test/deep' } });
    changes.notify();
  });
  const alert = harness.container.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain(translateSessionMessage('browser.pageCrashed'));
  expect(attention).toHaveBeenLastCalledWith(true);

  const button = [...alert.querySelectorAll('button')].find(node => node.textContent === translateSessionMessage('browser.reopenPage'))!;
  await clickElement(button);
  expect(lifetimes.map(mount => mount.initialUrl)).toEqual(['https://start.test/', 'https://start.test/deep']);
  expect(harness.container.querySelector('[role="alert"]')).toBeNull();
});

it('does not ask a cover to step aside for the Chrome install prompt: the start page needs no Chrome', async () => {
  const attention = vi.fn();
  await harness.render(<BrowserPageSurface browserId="b" partition="persist:gugu-browser-profile" initialUrl="about:blank"
    visible onHandle={() => {}} onAttention={attention} />);
  await act(async () => {
    const { changes } = lifetimes[0]!;
    changes.publish({ ...changes.get(), install: true });
    changes.notify();
  });
  expect(attention).not.toHaveBeenCalledWith(true);
});
