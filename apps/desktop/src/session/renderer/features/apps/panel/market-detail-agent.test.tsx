// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { followRendererSession, queryClient } from '@/lib/replica';
import type { AgentInstallationStatus, AgentPayload, Installation } from '@shared/core/agents/agent-payload';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { until } from '../../../../../../../../tests/support/awaitCondition';
import { typeInto } from '../../../../../../../../tests/support/testHarness';
import { toast } from '@renderer/lib/hooks/use-toast';
import { openWebLink } from '@renderer/lib/open-web-link';
import { agentSettings } from '@renderer/lib/stores/agent-replicas';
import { AgentAppDetailDialog } from '@renderer/features/apps/agent-app-detail-dialog';
// Modules here read the store through app-state-ref, which app-state binds when it loads; this test loaded app-state
// only through remote-hosts-store, so load it here as before.
import '@renderer/lib/stores/app-state';

const f = vi.hoisted(() => ({ install: vi.fn(), setUsed: vi.fn(), update: vi.fn(), cancelInstall: vi.fn(async () => true), progress: new Set<(progress: unknown) => void>(), override: null as AgentPayload | null, installed: false, config: { extraArgs: '--search' } as { extraArgs: string; env?: Record<string, string> } }));
const codex = { id: 'codex', name: 'Codex', status: 'missing', reading: 'not-detected', command: 'codex',
  installOptions: [{ method: 'mise', command: 'mise install http:gugu-codex', target: { kind: 'mise' } }],
  capabilities: { hostDependency: { updates: { kind: 'none' }, uninstall: { kind: 'none' } } },
} as unknown as AgentPayload;
const installState = () => f.installed ? { status: 'available', reading: 'installed' } : { status: 'missing', reading: 'not-detected' };
const current = () => f.override ?? ({ ...codex, ...installState() });

// Only transport replies are fixtures; the dialog, InstallSection and the install store are real.
vi.mock('@renderer/lib/ipc', async original => {
  const actual = await original<typeof import('@renderer/lib/ipc')>();
  const { agentInstallProgressChannel } = await import('@shared/events/appEvents');
  const agents = {
    listManagement: async () => [current()],
    getManagement: async () => current(),
    list: async () => [current()],
    listIcons: async () => ({}),
    listAgentInstallationStatus: async () => [f.override ?? { id: 'codex', ...installState(), used: { kind: 'auto' }, installations: [] } as unknown as AgentInstallationStatus],
    getSettings: async () => ({ value: f.config, defaults: {}, overrides: {} }),
    getInstallSourceVersions: async () => ({ sources: [] }),
    install: f.install, setUsedInstallation: f.setUsed, update: f.update, cancelInstall: f.cancelInstall, getManagedVersions: async () => ({ currentVersion: '', versions: [], inUse: [] }),
  };
  return { ...actual, rpc: { ...actual.rpc, agents }, rpcOn: () => ({ agents }), events: { on: (channel: unknown, listener: (progress: unknown) => void) => {
    if (channel !== agentInstallProgressChannel) return () => {};
    f.progress.add(listener); return () => f.progress.delete(listener);
  } } };
});
vi.mock('@renderer/lib/hooks/use-toast', async original => ({ ...await original<typeof import('@renderer/lib/hooks/use-toast')>(), toast: vi.fn() }));
vi.mock('@renderer/lib/open-web-link', async original => ({ ...await original<typeof import('@renderer/lib/open-web-link')>(), openWebLink: vi.fn() }));
vi.mock('./market-detail-agent-devices', () => ({ MarketAgentDevices: () => null }));

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  queryClient.clear();
  f.installed = false;
  f.override = null;
  f.install.mockReset();
  f.setUsed.mockReset();
  f.cancelInstall.mockClear();
  vi.mocked(toast).mockClear();
  f.config = { extraArgs: '--search' };
  followRendererSession('SIGNED_IN', 'market-agent-fixture');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); queryClient.clear(); followRendererSession('SIGNED_OUT', null); vi.unstubAllGlobals();
});

// A failed install used to drop the dialog back to a bare 'Install' with only a toast, gone before anyone read it.
it('says why the install failed and lets the person retry from the dialog', async () => {
  const cause = 'Failed to install http:gugu-codex@0.173.0: error sending request: dns error: No such host is known. (os error 11001)';
  f.install.mockResolvedValue({ success: false, error: { type: 'command-failed', message: 'Managed installation failed.',
    cause, output: 'WARN retrying download\nERROR ' + cause, stage: 'download' } });
  await act(async () => root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <AgentAppDetailDialog agentId='codex' onClose={() => {}} />
  </SessionLocalizationProvider></QueryClientProvider>));
  const install = translateSessionMessage('apps.installAction');
  const button = () => [...document.querySelectorAll('button')].find(b => b.textContent === install);
  await until('the Install button is offered', () => !!button());
  expect(document.querySelector('[role=alert]')).toBeNull();
  await act(async () => button()!.click());
  await until('the failure is shown in the dialog', () => !!document.querySelector('[role=alert]'));
  const alert = document.querySelector('[role=alert]')!;
  expect(f.install).toHaveBeenCalledExactlyOnceWith('codex', 'mise', undefined);
  // A sentence the person can act on; the tool's own words are in the details, once.
  expect(alert.querySelector('p')?.textContent).toBe(translateSessionMessage('agentsPage.errCommandFailed'));
  expect(alert.querySelector('pre')?.textContent).toBe('WARN retrying download\nERROR ' + cause + '\n\nFailed at stage: download');
  expect(alert.querySelector('[data-copy-button=code]')).not.toBeNull();
  const retry = [...document.querySelectorAll('button')].find(b => b.textContent === translateSessionMessage('agentsPage.retry'));
  expect(retry).toBeDefined();
  await act(async () => retry!.click());
  await until('retry runs the same installation', () => f.install.mock.calls.length === 2);
});

// #3287 moved installed agents into this dialog and left 高级 behind: extra arguments and env could no longer be edited.
it('keeps its frame when switching from Program to Advanced and back', async () => {
  f.installed = true;
  await act(async () => root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <AgentAppDetailDialog agentId="codex" onClose={() => {}} />
  </SessionLocalizationProvider></QueryClientProvider>));
  await until('Program is available', () => !!document.querySelector('[data-testid=agent-installation-row]'));
  const dialog = document.querySelector<HTMLElement>('[data-testid=market-detail-dialog]')!;
  const tab = () => dialog.querySelector<HTMLButtonElement>('[data-testid=agent-advanced-settings]')!;
  const program = dialog.querySelector<HTMLButtonElement>('[role=tab][aria-selected=true]')!;
  expect(dialog.style.width).toBe('520px');
  expect(dialog.style.height).toBe('492px');
  expect(tab().getAttribute('aria-selected')).toBe('false');

  await act(async () => tab().click());
  expect(tab().getAttribute('aria-selected')).toBe('true');
  expect(dialog.querySelector('[data-testid=manual-override-open]')).not.toBeNull();
  await until('the stored extra arguments are shown', () => document.querySelector<HTMLInputElement>('#agent-extraArgs')?.value === '--search');

  await act(async () => program.click());
  expect(tab().getAttribute('aria-selected')).toBe('false');
  expect(dialog.style.height).toBe('492px');
  expect(dialog.querySelector('[data-testid=agent-advanced-panel]')).toBeNull();
});

it('offers Advanced on the chosen device before installation', async () => {
  await act(async () => root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <AgentAppDetailDialog agentId="codex" onClose={() => {}} />
  </SessionLocalizationProvider></QueryClientProvider>));
  await until('the Install button is offered', () => [...document.querySelectorAll('button')].some(b => b.textContent === translateSessionMessage('apps.installAction')));
  expect(document.querySelector('[data-testid=agent-advanced-settings]')).not.toBeNull();
  expect(document.querySelector('[data-testid=agent-advanced-panel]')).toBeNull();
});

it('opens the documented setup when there is no managed installation action', async () => {
  const installDocs = 'https://example.test/agent-setup';
  f.override = { ...codex, installDocs, installOptions: [], installations: [], used: { kind: 'auto' } };
  await act(async () => root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <AgentAppDetailDialog agentId='codex' onClose={() => {}} />
  </SessionLocalizationProvider></QueryClientProvider>));

  const dialogButtons = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid=market-detail-dialog] button')];
  const docs = () => dialogButtons().find(button => button.textContent === translateSessionMessage('agentsPage.installDocsLink'));
  await until('the setup documentation action is available', () => !!docs());
  expect(dialogButtons().some(button => button.textContent === translateSessionMessage('apps.installAction'))).toBe(false);
  await act(async () => docs()?.click());
  expect(openWebLink).toHaveBeenCalledExactlyOnceWith(installDocs, 'app');
});


it('keeps a newer environment edit when the host confirms an earlier save', async () => {
  f.installed = true;
  f.config = { extraArgs: '--search', env: { EXAMPLE: '' } };
  await act(async () => root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <AgentAppDetailDialog agentId='codex' onClose={() => {}} />
  </SessionLocalizationProvider></QueryClientProvider>));
  const toggle = () => document.querySelector<HTMLButtonElement>('[data-testid=agent-advanced-settings]');
  await until('the settings are available', () => !!toggle());
  await act(async () => toggle()!.click());
  const value = () => document.querySelector<HTMLInputElement>('input[aria-label="value"]');
  await until('the saved variable is shown', () => !!value());
  await typeInto(value()!, 'draft');
  f.config = { extraArgs: '--verbose', env: { EXAMPLE: '' } };
  await act(async () => { await agentSettings.refresh(null, 'codex'); });
  await until('the clean field reflects the host refresh', () => document.querySelector<HTMLInputElement>('#agent-extraArgs')?.value === '--verbose');
  expect(value()!.value).toBe('draft');
});

it.each([true, false])('keeps the update action consistent with the refreshed device after reopening (remaining %s)', async (remaining) => {
  const managed = (version: string): AgentPayload => ({
    ...codex, id: 'claude', name: 'Claude Code', status: 'available', reading: 'installed',
    used: { kind: 'method', method: 'mise' },
    capabilities: { hostDependency: { updates: { kind: 'supported', update: { kind: 'package-manager' } } } },
    installations: [{ id: 'managed', version, latestVersion: '2.1.332', updateAvailable: version !== '2.1.332',
      isActive: true, status: 'available', manageable: true, realpath: '/fixture/claude', provenance: { kind: 'mise', ours: true } }],
  } as unknown as AgentPayload);
  f.override = managed('2.1.278');
  f.update.mockImplementationOnce(async () => {
    f.override = managed(remaining ? '2.1.278' : '2.1.332');
    return { success: true, data: {} };
  });
  const open = () => root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <AgentAppDetailDialog agentId="claude" onClose={() => {}} />
  </SessionLocalizationProvider></QueryClientProvider>);
  const button = () => [...document.querySelectorAll('button')].find(b => b.textContent === translateSessionMessage('agentsPage.programUpgrade'));
  await act(async () => open());
  await until('the older managed copy offers Update', () => !!button());
  await act(async () => button()!.click());
  const title = remaining ? 'Update still available for Claude Code v2.1.332' : 'Claude Code updated to v2.1.332';
  await until('the receipt describes the refreshed device', () => vi.mocked(toast).mock.calls.some(([message]) => message.title === title));
  expect(!!button()).toBe(remaining);
  await act(async () => root.render(null));
  await act(async () => open());
  await until('the device version is rendered after reopening', () => document.querySelector('[data-testid=market-detail-dialog]')?.textContent?.includes(remaining ? 'v2.1.278' : 'v2.1.332') === true);
  expect(!!button()).toBe(remaining);
});

// The market detail used to spin a bare 'Downloading…' through every stage and every source switch.
it('shows the settings install row while installing: stage, source switch, measured bytes, cancel', async () => {
  f.install.mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <AgentAppDetailDialog agentId='codex' onClose={() => {}} />
  </SessionLocalizationProvider></QueryClientProvider>));
  const install = () => [...document.querySelectorAll('button')].find(b => b.textContent === translateSessionMessage('apps.installAction'));
  await until('the Install button is offered', () => !!install());
  await act(async () => install()!.click());
  const row = () => document.querySelector<HTMLElement>('[data-testid=market-detail-install-progress]');
  await until('the progress row replaces the Install button', () => !!row() && !install());
  const emit = (progress: object) => act(async () => { for (const listener of f.progress) listener({ providerId: 'codex', elapsedMs: 1, ...progress }); });

  await emit({ phase: 'resolving', sourceSwitched: true });
  expect(row()!.textContent).toContain(translateSessionMessage('agentsPage.phaseResolving'));
  expect(row()!.textContent).toContain(translateSessionMessage('agentsPage.installSourceSwitched'));

  await emit({ phase: 'downloading', bytesDone: 4_000_000, sourceSwitched: true });
  expect(row()!.textContent).not.toContain('%');
  expect(row()!.querySelector('[data-testid=install-progress-track]')).toBeNull();

  await emit({ phase: 'downloading', bytesDone: 5_000_000, bytesTotal: 20_000_000, sourceSwitched: true });
  expect(row()!.textContent).toContain('25%');
  expect(row()!.querySelector('[data-testid=install-progress-determinate]')).not.toBeNull();

  const cancel = [...row()!.querySelectorAll('button')].find(b => b.textContent === translateSessionMessage('agentsPage.installCancel'));
  await act(async () => cancel!.click());
  expect(f.cancelInstall).toHaveBeenCalledExactlyOnceWith('codex');
});


const localProgram: Installation = {
  id: '/fixture/local/codex', realpath: '/fixture/local/codex', pathEntry: '/fixture/local/codex',
  isActive: true, manageable: false, provenance: { kind: 'homebrew', confidence: 'confirmed' },
  status: 'available', version: '0.173.0', latestVersion: '0.173.0', updateAvailable: false,
};
const managedProgram: Installation = {
  ...localProgram, id: 'managed', realpath: '/fixture/managed/codex', pathEntry: null,
  manageable: true, provenance: { kind: 'mise', confidence: 'confirmed', ours: true },
};
const installedProgram = (overrides: Partial<AgentPayload> = {}): AgentPayload => ({
  ...codex, status: 'available', reading: 'installed', version: '0.173.0', latestVersion: '0.173.0',
  used: { kind: 'auto' }, installations: [localProgram], ...overrides,
});
const programRow = () => document.querySelector<HTMLElement>('[data-testid=agent-installation-row]');
const sourceInput = (source: 'agentsPage.sourceLocal' | 'agentsPage.sourceManaged') =>
  [...(programRow()?.querySelectorAll('label') ?? [])].find(label => label.textContent?.includes(translateSessionMessage(source)))
    ?.querySelector<HTMLInputElement>('input[type=radio]');
const installedRadio = () => sourceInput('agentsPage.sourceLocal');
const managedRadio = () => sourceInput('agentsPage.sourceManaged');
const progress = () => programRow()?.querySelector('[data-testid=market-detail-install-progress]');

async function showInstalledProgram(overrides?: Partial<AgentPayload>) {
  f.override = installedProgram(overrides);
  await act(async () => root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <AgentAppDetailDialog agentId="codex" onClose={() => {}} />
  </SessionLocalizationProvider></QueryClientProvider>));
  await until('the installed local copy is selected', () => installedRadio()?.checked === true);
}

it('installs the missing managed copy from its radio once even with the local copy up to date', async () => {
  await showInstalledProgram();
  const inFlight = Promise.withResolvers<unknown>();
  f.install.mockReturnValueOnce(inFlight.promise);
  expect(programRow()?.textContent).toContain(translateSessionMessage('agentsPage.programCurrent'));
  expect(programRow()?.textContent).not.toContain(translateSessionMessage('agentsPage.programUpgrade'));
  expect(managedRadio()?.disabled).toBe(false);

  await act(async () => managedRadio()?.click());
  await until('the existing progress appears', () => !!progress());
  expect(managedRadio()?.disabled).toBe(true);
  expect(managedRadio()?.checked).toBe(false);
  expect(installedRadio()?.checked).toBe(true);
  await act(async () => managedRadio()?.click());
  expect(f.install).toHaveBeenCalledExactlyOnceWith('codex', 'mise', undefined);
  expect(f.setUsed).not.toHaveBeenCalled();

  f.override = installedProgram({
    used: { kind: 'method', method: 'mise' },
    installations: [{ ...localProgram, isActive: false }, managedProgram],
  });
  await act(async () => inFlight.resolve({ success: true, data: {} }));
  await until('the successful host selection is shown', () => managedRadio()?.checked === true);
  expect(installedRadio()?.checked).toBe(false);
  expect(f.setUsed).toHaveBeenCalledExactlyOnceWith('codex', { kind: 'method', method: 'mise' });
});

it.each(['failure', 'cancelled'] as const)('keeps the local copy selected after a managed install %s', async (outcome) => {
  await showInstalledProgram();
  const inFlight = Promise.withResolvers<unknown>();
  f.install.mockReturnValueOnce(inFlight.promise);
  await act(async () => managedRadio()?.click());
  await until('the existing progress appears', () => !!progress());
  if (outcome === 'cancelled') {
    const cancel = [...(progress()?.querySelectorAll('button') ?? [])].find(button => button.textContent === translateSessionMessage('agentsPage.installCancel'));
    expect(cancel).toBeDefined();
    await act(async () => cancel?.click());
    expect(f.cancelInstall).toHaveBeenCalledExactlyOnceWith('codex');
  }
  await act(async () => inFlight.resolve({
    success: false, error: outcome === 'cancelled' ? { type: 'cancelled' }
      : { type: 'command-failed', message: 'Managed installation failed.', output: 'download failed' },
  }));
  await until('the existing progress is dismissed', () => !progress());
  expect(installedRadio()?.checked).toBe(true);
  expect(managedRadio()?.checked).toBe(false);
  expect(managedRadio()?.disabled).toBe(false);
  expect(f.install).toHaveBeenCalledExactlyOnceWith('codex', 'mise', undefined);
  expect(f.setUsed).not.toHaveBeenCalled();
  if (outcome === 'failure') expect(programRow()?.querySelector('[role=alert]')).not.toBeNull();
});

it('selects an available managed copy without requesting another install', async () => {
  await showInstalledProgram({ installations: [localProgram, { ...managedProgram, isActive: false }] });
  await act(async () => managedRadio()?.click());
  await until('the existing selection RPC runs', () => f.setUsed.mock.calls.length === 1);
  expect(f.setUsed).toHaveBeenCalledExactlyOnceWith('codex', { kind: 'method', method: 'mise' });
  expect(f.install).not.toHaveBeenCalled();
});

it('does not show a managed source if the agent has no managed installation method', async () => {
  await showInstalledProgram({
    installOptions: [],
    installations: [localProgram, { ...managedProgram, status: 'missing', version: null, isActive: false }],
  });
  expect(managedRadio()).toBeUndefined();
  expect(f.install).not.toHaveBeenCalled();
});
