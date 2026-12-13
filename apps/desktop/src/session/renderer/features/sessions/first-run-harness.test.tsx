// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { FirstRunHarness } from '@/components/firstRun/FirstRunHarness';
import { queryClient } from '@/lib/replica';
import { until } from '../../../../../../../tests/support/awaitCondition';

const f = vi.hoisted(() => ({ queue: vi.fn(), remember: vi.fn(), save: vi.fn(), done: vi.fn(), local: vi.fn(), homes: vi.fn(), bring: vi.fn(), read: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key }) }));
// The real settings client over main's two calls.
vi.mock('@renderer/lib/ipc', () => ({ events: { on: () => () => {} }, rpcOn: () => ({}), rpc: { appSettings: { getWithMeta: f.read, update: f.save } } }));
vi.mock('@renderer/lib/components/app-icon', () => ({ AppIcon: () => null }));
vi.mock('@/components/firstRun/agent-installer', () => ({ installAgents: f.queue }));
vi.mock('@/lib/firstRun', () => ({ writeFirstRunHarness: f.remember }));
vi.mock('@renderer/lib/stores/use-agents', () => ({
  useAgents: () => ({ state: 'value', value: ['codex', 'claude', 'qwen', 'a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => ({ id })), stale: false, error: null }),
}));
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: async () => ({ importAgentHome: f.bring }) }));
vi.mock('@renderer/features/settings/subscriptions/subscription-queries', () => ({ errorText: (error: unknown) => String(error) }));
vi.mock('@renderer/features/settings/subscriptions/first-install-import-notice', async () => {
  const { replica } = await import('@/lib/replica');
  return { firstInstallImportHomes: replica({ name: 'testFirstInstallImportHomes', scope: 'device', read: (_device: string, _machine: null) => f.homes() }) };
});
// The shared installation status the agent store and Settings read; here a device entry over `f.local`.
vi.mock('@renderer/lib/stores/agent-replicas', async () => {
  const { replica } = await import('@/lib/replica');
  return { agentInstallationStatus: replica({ name: 'testAgentInstallationStatus', scope: 'device', read: (_device: string, _machine: null) => f.local() }) };
});

let host: HTMLDivElement; let root: Root;
const render = () => act(async () => root.render(<FirstRunHarness userId="qa-user" onDone={f.done} />));
const next = () => host.querySelector<HTMLButtonElement>('[data-testid="first-run-harness-continue"]')!;
const choice = (id: string) => host.querySelector<HTMLInputElement>(`[data-testid="first-run-harness-${id}"] input`)!;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  f.queue.mockReset().mockResolvedValue(undefined); f.remember.mockReset().mockResolvedValue(undefined); f.save.mockReset().mockResolvedValue(undefined); f.done.mockReset();
  f.read.mockReset().mockResolvedValue({ value: { lastPicked: null, lastStarted: null }, defaults: {}, overrides: {} });
  f.local.mockReset().mockResolvedValue([]); f.homes.mockReset().mockResolvedValue([]); f.bring.mockReset().mockResolvedValue({ success: true, data: { issues: [] } });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); queryClient.clear(); });

describe('first-run agent selection (#7582)', () => {
  it('defaults to Codex, allows both, and continues once the choice is recorded', async () => {
    await render();
    expect(choice('codex').checked).toBe(true); expect(choice('claude').checked).toBe(false);
    await act(async () => choice('claude').click());
    expect(choice('codex').checked && choice('claude').checked).toBe(true);
    await act(async () => next().click());
    expect(f.queue).toHaveBeenCalledWith(['codex', 'claude']);
    await until('the pick is remembered', () => f.save.mock.calls.length > 0);
    expect(f.save).toHaveBeenCalledWith('newSessionMemory', { lastPicked: 'codex', lastStarted: null });
    expect(f.remember).toHaveBeenCalledWith('qa-user', ['codex', 'claude']);
    expect(f.done).toHaveBeenCalledOnce();
  });
  it('requires a selection and queues the picked agents', async () => {
    await render(); await act(async () => choice('codex').click());
    expect(next().disabled).toBe(true);
    await act(async () => choice('claude').click()); await act(async () => next().click());
    expect(f.queue).toHaveBeenCalledWith(['claude']);
    await until('the pick is remembered', () => f.save.mock.calls.length > 0);
    expect(f.save).toHaveBeenCalledWith('newSessionMemory', { lastPicked: 'claude', lastStarted: null });
  });
  it('skips without choosing, installing or recording an agent', async () => {
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="first-run-harness-skip"]')!.click());
    expect(f.done).toHaveBeenCalledWith([]);
    expect(f.queue).not.toHaveBeenCalled(); expect(f.save).not.toHaveBeenCalled(); expect(f.remember).not.toHaveBeenCalled();
  });
  it('keeps failed setup saves on screen without starting an unrecorded install', async () => {
    f.remember.mockRejectedValueOnce(new Error('offline'));
    await render(); await act(async () => next().click());
    expect(f.queue).not.toHaveBeenCalled(); expect(f.done).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('offline');
  });
  it.each([
    ['is still being read', () => new Promise(() => {})],
    ['cannot be read', () => Promise.reject(new Error('disk I/O error'))],
  ])('continues with the ticked agent while the last pick %s', async (_state, read) => {
    f.read.mockImplementation(read);
    await render(); await act(async () => {});
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(next().disabled).toBe(false);
    await act(async () => next().click());
    expect(f.queue).toHaveBeenCalledWith(['codex']);
    expect(f.done).toHaveBeenCalledWith(['codex']);
  });
  it('says on each tile what this computer has', async () => {
    f.local.mockResolvedValue([
      { id: 'codex', reading: 'installed', version: '0.160.0', versionSupported: true },
      { id: 'claude', reading: 'detected-but-broken', version: null, versionSupported: null },
    ]);
    await render();
    const line = (id: string) => host.querySelector(`[data-testid="first-run-harness-${id}-local"]`)?.textContent
    await until('both tiles read this computer', () => Boolean(line('codex') && line('claude')));
    expect(host.querySelector('[data-testid="first-run-harness-codex-local"]')?.textContent).toBe('firstRun.harnessLocalUsable');
    expect(host.querySelector('[data-testid="first-run-harness-claude-local"]')?.textContent).toBe('firstRun.harnessLocalBroken');
  });

  const home = (providerId: string, signedIn: boolean, groups: string[]) =>
    ({ providerId, name: providerId, signedIn, groups: groups.map((id) => ({ id, count: 1 })) });
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-testid="first-run-bring-${id}"]`);
  const line = (id: string) => row(id)!.querySelector('small')!.textContent;

  it('shows the other agents as a note nobody can press or reach', async () => {
    await render();
    const more = host.querySelector<HTMLElement>('[data-testid="first-run-harness-more"]')!;
    expect(more.querySelectorAll('button, a, input, [tabindex], [role]')).toHaveLength(0);
    expect(more.querySelector('p')!.textContent).toBe('firstRun.harnessMore firstRun.harnessMoreHint');
    expect(more.querySelector('i')!.textContent).toBe('+1');
    expect(host.querySelector('[data-testid="first-run-bring"]')).toBeNull();
  });

  it('uses a detected Claude terminal sign-in without importing settings', async () => {
    f.homes.mockResolvedValue([home('claude', true, [])]);
    await render();
    await until('the sign-in is available', () => Boolean(row('claude')));
    expect(line('claude')).toBe('firstRun.bringSignIn');
    await act(async () => next().click());
    await until('the page is done', () => f.done.mock.calls.length > 0);
    expect(f.bring.mock.calls.map(([input]) => input)).toEqual([{ providerId: 'claude', groups: [], signInSource: 'terminal' }]);
  });

  it('brings every ticked agent with its sign-in and records the unticked one as starting fresh', async () => {
    f.homes.mockResolvedValue([home('codex', true, ['settings', 'hooks', 'rules']), home('claude', false, ['skills']), home('qwen', false, ['rules'])]);
    await render();
    await until('the rows read this computer', () => Boolean(row('qwen')));
    expect(line('codex')).toBe(['firstRun.bringSignIn', 'agentHome.groups.rules', 'firstRun.bringSettings'].join('firstRun.bringSeparator'));
    expect(line('qwen')).toBe('agentHome.groups.rules');
    await act(async () => row('claude')!.querySelector('input')!.click());
    await act(async () => next().click());
    await until('the page is done', () => f.done.mock.calls.length > 0);
    expect(f.bring.mock.calls.map(([input]) => input)).toEqual([
      { providerId: 'codex', groups: ['rules', 'settings'], signInSource: 'terminal' },
      { providerId: 'claude', groups: [], skip: true, signInSource: 'gugu' },
      { providerId: 'qwen', groups: ['rules'] },
    ]);
  });

  it('stays on the page and names the agent whose setup could not be brought', async () => {
    f.homes.mockResolvedValue([home('codex', true, ['rules'])]);
    f.bring.mockResolvedValue({ success: false, error: 'disk' });
    await render();
    await until('the row reads this computer', () => Boolean(row('codex')));
    await act(async () => next().click());
    await until('the failure is said', () => Boolean(host.querySelector('[role="alert"]')));
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('firstRun.bringFailed');
    expect(f.done).not.toHaveBeenCalled(); expect(f.queue).not.toHaveBeenCalled();
  });
});
