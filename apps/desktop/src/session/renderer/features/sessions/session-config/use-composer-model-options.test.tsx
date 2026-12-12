// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ reads: [] as unknown[][], auth: vi.fn(), pendingImport: false }));
vi.mock('@/lib/replica', () => ({ useReplica: (model: { name: string }, args: unknown[] | null) => {
  if (!args) return { state: 'unknown' };
  state.reads.push([model.name, ...args]);
  if (model.name === 'agentsMetadata') return { state: 'value', value: [{ id: 'dsh', name: 'DeepSeek Harness', capabilities: { modelProtocols: ['anthropic-messages'], customModel: true } }] };
  if (model.name === 'customModels') return { state: 'value', value: [{
    id: args[0] === 'remote-device' ? 'remote-connection' : 'local-connection', name: 'DeepSeek', pendingImport: state.pendingImport && args[0] === 'remote-device',
    preset: null, endpoints: [{ protocol: 'anthropic-messages', baseUrl: 'https://api.deepseek.com' }], keySaved: true,
    models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
  }] };
  return { state: 'unknown' };
} }));
vi.mock('@renderer/features/library/library-host', () => ({ useLibraryHost: () => ({ remote: null }) }));
vi.mock('@renderer/lib/stores/use-agents', () => ({ useAgents: () => ({ state: 'value', value: [{ id: 'dsh', name: 'DeepSeek Harness', capabilities: { modelProtocols: ['anthropic-messages'], customModel: true } }] }) }));
vi.mock('@renderer/lib/stores/agent-replicas', () => ({ agentsMetadata: { name: 'agentsMetadata' } }));
vi.mock('./custom-models', () => ({ customModels: { name: 'customModels' } }));
vi.mock('@renderer/features/settings/subscriptions/subscription-queries', () => ({ subscriptionPlan: { name: 'subscriptionPlan' } }));
vi.mock('@renderer/lib/stores/use-agent-auth-status', () => ({ useAgentAuthStatus: (...args: unknown[]) => { state.auth(...args); return { auth: null }; } }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }));
vi.mock('@/i18n/vendorName', () => ({ vendorName: (name: string) => name }));
vi.mock('./model-provider-icon', () => ({ modelProviderIcon: () => undefined }));
vi.mock('@/lib/appLinks', () => ({ billingLinksAvailable: () => false }));
vi.mock('@/lib/session/openDashboard', () => ({ openDashboard: vi.fn() }));
vi.mock('@/platform', () => ({ platform: { capabilities: { modelSettings: true } } }));
vi.mock('@renderer/lib/open-shell-settings', () => ({ openShellSettings: vi.fn() }));

import { openShellSettings } from '@renderer/lib/open-shell-settings';
import { composerModelFooter, useComposerModelFooter, useComposerModelOptions } from './use-composer-model-options';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { state.reads.length = 0; state.auth.mockClear(); state.pendingImport = false; });

it.each(['remote-device', null])('reads connection IDs and auth from the execution machine %s even outside a LibraryHost', async (machine) => {
  const host = document.createElement('div');
  const root = createRoot(host);
  function Menu() {
    const options = useComposerModelOptions(null, [], 'dsh', machine);
    return <output>{JSON.stringify(Object.keys(options ?? {}))}</output>;
  }
  try {
    await act(async () => root.render(<Menu />));
    expect(JSON.parse(host.textContent!)).toContain(`custom:${machine ? 'remote' : 'local'}-connection:deepseek-chat`);
    expect(JSON.parse(host.textContent!)).not.toContain(`custom:${machine ? 'local' : 'remote'}-connection:deepseek-chat`);
    expect(state.reads).toContainEqual(['customModels', machine]);
    expect(state.reads).toContainEqual(['agentsMetadata', machine]);
    expect(state.auth).toHaveBeenCalledWith('dsh', { machine, probe: false });
  } finally { await act(async () => root.unmount()); }
});

it.each(['remote-device', null])('opens model settings for the same execution machine %s', (machine) => {
  composerModelFooter([], machine).onManageModels();
  expect(openShellSettings).toHaveBeenLastCalledWith('model', undefined, machine);
});

it.each(['remote-device', null])('reads import notices from the execution machine %s', async (machine) => {
  state.pendingImport = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  function Footer() {
    const footer = useComposerModelFooter([], machine);
    return <button onClick={footer.onManageModels}>{'manageModelsNotice' in footer ? footer.manageModelsNotice : undefined}</button>;
  }
  try {
    await act(async () => root.render(<Footer />));
    expect(host.textContent).toBe(machine ? 'customModels.pendingCount' : 'customModels.reviewCount');
    await act(async () => host.querySelector('button')!.click());
    expect(openShellSettings).toHaveBeenLastCalledWith('model', undefined, machine);
  } finally { await act(async () => root.unmount()); }
});
