import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { HeldScripts } from '@renderer/features/sessions/view/held-scripts';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@/styles/tokens.css';

const scripts = vi.hoisted(() => ({ held: vi.fn(), run: vi.fn() }));
const page = vi.hoisted(() => ({ projectId: 'project', sessionId: 'session', workspaceId: 'workspace' }));
vi.mock('@renderer/features/sessions/session-view-context', () => ({ useSessionViewContext: () => page }));
const told = vi.hoisted(() => new Set<() => void>());
vi.mock('@renderer/lib/ipc', () => ({ rpc: {}, events: { on: (_channel: unknown, heard: () => void) => { told.add(heard); return () => { told.delete(heard); }; } } }));
vi.mock('@renderer/features/sessions/workspace-backend/workspace-backend', () => ({ workspaceRpc: () => ({ scripts }) }));

let harness: ReturnType<typeof createReactHarness> | null = null;
afterEach(() => { harness?.cleanup(); harness = null; scripts.held.mockReset(); scripts.run.mockReset(); });
const draw = async (width = 1400) => {
  harness = createReactHarness();
  await harness.render(<SessionLocalizationProvider><div style={{ width, background: 'var(--bg)' }}><HeldScripts /></div></SessionLocalizationProvider>);
  await act(async () => { await vi.waitFor(() => expect(scripts.held).toHaveBeenCalled()); });
  return harness.container;
};
const buttons = (at: HTMLElement) => [...at.querySelectorAll('button')];

it('says why the scripts did not run, with a button for each, and lets one run at a time', async () => {
  scripts.held.mockResolvedValue(['setup', 'run', 'teardown']);
  let ended!: (done: boolean) => void;
  scripts.run.mockReturnValue(new Promise((resolve) => { ended = resolve; }));
  const at = await draw();
  expect(scripts.held).toHaveBeenCalledExactlyOnceWith('project', 'workspace');
  expect(at.querySelector('span')!.textContent!.length).toBeGreaterThan(20);
  expect(buttons(at)).toHaveLength(3);
  // One line where there is room for it.
  expect(at.querySelector('[data-testid="held-scripts"]')!.getBoundingClientRect().height).toBeLessThan(60);
  await act(async () => { await userEvent.click(buttons(at)[1]!); });
  expect(scripts.run).toHaveBeenCalledExactlyOnceWith('project', 'workspace', 'run');
  expect(buttons(at).every((button) => button.disabled)).toBe(true);
  await act(async () => { ended(true); });
  expect(buttons(at).some((button) => button.disabled)).toBe(false);
});

it('comes up on a page that is open already when a sandbox runs in the project for the first time', async () => {
  page.workspaceId = 'open-before';
  scripts.held.mockResolvedValue([]);
  const at = await draw();
  expect(buttons(at)).toHaveLength(0);
  scripts.held.mockResolvedValue(['setup']);
  await act(async () => { for (const hear of told) hear(); await vi.waitFor(() => expect(scripts.held).toHaveBeenCalledTimes(2)); });
  await vi.waitFor(() => expect(buttons(at)).toHaveLength(1));
});

it('is not there when no script was held back', async () => {
  page.workspaceId = 'another';
  scripts.held.mockResolvedValue([]);
  expect((await draw()).querySelector('[data-testid="held-scripts"]')).toBeNull();
});
