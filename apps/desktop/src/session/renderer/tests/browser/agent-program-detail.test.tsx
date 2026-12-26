import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { runInAction } from 'mobx';
import { setLocalePreference } from '@/i18n';
import { followRendererSession, queryClient } from '@/lib/replica';
import { AgentAppDetailDialog } from '@renderer/features/apps/agent-app-detail-dialog';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { agentIcons } from '@gugu/session-plugins/agent-icons';
import type { AgentInstallProgress } from '@gugu/session-core/workspace-server';
import type { AgentInstallationStatus, AgentPayload, Installation } from '@shared/core/agents/agent-payload';
import '@renderer/lib/stores/app-state';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@/styles/tokens.css';
import '@renderer/index.css';

const local: Installation = {
  id: '/usr/local/bin/codex', realpath: '/usr/local/bin/codex', pathEntry: '/usr/local/bin/codex',
  isActive: true, manageable: false, provenance: { kind: 'homebrew', confidence: 'confirmed' },
  status: 'available', version: '0.162.0', latestVersion: '0.173.0', updateAvailable: true,
};
const managed: Installation = {
  ...local, id: 'managed', realpath: '/fixture/gugu/mise/bin/codex', pathEntry: null,
  manageable: true, provenance: { kind: 'mise', confidence: 'confirmed', ours: true },
  version: '0.173.0', updateAvailable: false,
};
const fixtures = vi.hoisted(() => ({
  managed: false,
  officeLocalOnly: false,
  install: vi.fn(),
  setUsed: vi.fn(),
  update: vi.fn(),
  settings: vi.fn(),
  reset: vi.fn(),
  listeners: new Set<(progress: AgentInstallProgress) => void>(),
}));

function status(machine: string | null): AgentInstallationStatus {
  const installedOnOffice = fixtures.officeLocalOnly ? { ...local, version: '0.173.0', updateAvailable: false } : managed;
  const active = machine === 'office' ? installedOnOffice : machine === null ? (fixtures.managed ? managed : local) : undefined;
  return {
    id: 'codex', status: active ? 'available' : 'missing', reading: active ? 'installed' : 'not-detected',
    command: active?.realpath ?? null, version: active?.version ?? null, latestVersion: '0.173.0',
    updateAvailable: active?.updateAvailable ?? false,
    installations: machine === 'office' ? [installedOnOffice] : machine === null ? (
      fixtures.managed ? [{ ...local, isActive: false }, managed] : [local]
    ) : [],
    used: active === managed ? { kind: 'method', method: 'mise' } : { kind: 'auto' },
    usedId: active?.id ?? 'auto',
    installOptions: [
      { method: 'mise', command: 'mise install http:gugu-codex', registry: 'official' },
      { method: 'mise', command: 'mise install http:gugu-codex', registry: 'npmmirror' },
    ],
  };
}
function details(machine: string | null): AgentPayload {
  return {
    ...status(machine), name: 'Codex', description: 'Write code and run commands across your project.',
    publisher: 'OpenAI',
    capabilities: { hostDependency: { updates: { kind: 'none' }, uninstall: { kind: 'none' } } },
  } as AgentPayload;
}

// Fixture at the host transport. The dialog, device picker, queries and install mutations are the product components.
vi.mock('@renderer/lib/ipc', async original => {
  const actual = await original<typeof import('@renderer/lib/ipc')>();
  const { agentInstallProgressChannel } = await import('@shared/events/appEvents');
  const host = (machine: string | null) => ({
    ...actual.rpc,
    agents: {
      listManagement: async () => [details(machine)],
      getManagement: async () => details(machine),
      list: async () => [details(machine)],
      listIcons: async () => ({ codex: agentIcons.codex }),
      listAgentInstallationStatus: async () => [status(machine)],
      getInstallSourceVersions: async () => ({}),
      getManagedVersions: async () => ({ currentVersion: '0.173.0', versions: ['0.173.0'], inUse: [] }),
      getSettings: async () => {
        const value = { extraArgs: machine === 'office' ? '--office' : '--local' };
        return { value, defaults: {}, overrides: value };
      },
      getDefaultSettings: async () => fixtures.reset(machine),
      updateSettings: async (_id: string, config: unknown) => fixtures.settings(machine, config),
      install: (...args: unknown[]) => fixtures.install(machine, ...args),
      setUsedInstallation: async (...args: unknown[]) => fixtures.setUsed(machine, ...args),
      update: (...args: unknown[]) => fixtures.update(machine, ...args),
    },
  });
  return { ...actual, rpc: host(null), rpcOn: host, onMachineEvent: () => () => {},
    events: { on: (channel: unknown, listener: (progress: AgentInstallProgress) => void) => {
      if (channel !== agentInstallProgressChannel) return () => {};
      fixtures.listeners.add(listener);
      return () => { fixtures.listeners.delete(listener); };
    } },
  };
});

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  fixtures.managed = false;
  fixtures.officeLocalOnly = false;
  vi.resetAllMocks();
  queryClient.clear();
  followRendererSession('SIGNED_IN', 'program-detail-browser');
  runInAction(() => {
    for (const [id, label] of [['office', 'MacBook Pro'], ['empty', 'Windows PC']]) {
      remoteHostsStore.hosts.set(id!, {
        device: { id, label, isOnline: true, platform: id === 'office' ? 'macos' : 'win32', lastSeenAt: null, sessionDigest: null, directTerminal: false },
        link: 'open', synced: true,
      } as never);
    }
  });
  container = document.createElement('div');
  container.className = 'gugu-skin emlight';
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
  document.documentElement.removeAttribute('data-theme');
  setLocalePreference('en-US');
  runInAction(() => { remoteHostsStore.hosts.delete('office'); remoteHostsStore.hosts.delete('empty'); });
  followRendererSession('SIGNED_OUT', null);
  queryClient.clear();
});

async function mount() {
  root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <AgentAppDetailDialog agentId="codex" onClose={() => {}} />
  </SessionLocalizationProvider></QueryClientProvider>);
  await expect.element(page.getByRole('dialog', { name: 'Codex', exact: true })).toBeVisible();
}

it('switches from a user-installed copy only after asking, and waits for the reported selection', async () => {
  await page.viewport(1100, 760);
  await mount();
  const localCopy = page.getByRole('radio', { name: /Installed on this computer/ });
  const managedCopy = page.getByRole('radio', { name: /Managed by Gugu/ });
  await expect.element(localCopy).toBeChecked();
  await expect.element(managedCopy).toBeEnabled();
  const install = Promise.withResolvers<unknown>();
  fixtures.install.mockReturnValueOnce(install.promise);
  await page.getByRole('button', { name: 'Install and switch', exact: true }).click();
  const ask = page.getByTestId('agent-switch-confirmation');
  await expect.element(ask).toHaveTextContent('Switch to Gugu’s Codex v0.173.0?');
  expect(fixtures.install).not.toHaveBeenCalled();
  await ask.getByRole('button', { name: 'Install and switch' }).click();
  await expect.element(page.getByTestId('market-detail-install-progress')).toBeVisible();
  expect(fixtures.install).toHaveBeenCalledExactlyOnceWith(null, 'codex', 'mise', undefined);
  expect(fixtures.update).not.toHaveBeenCalled();
  await expect.element(localCopy).toBeChecked();
  await expect.element(managedCopy).not.toBeChecked();
  fixtures.managed = true;
  install.resolve({ success: true });
  await expect.poll(() => fixtures.setUsed.mock.calls).toEqual([[null, 'codex', { kind: 'method', method: 'mise' }]]);
  await expect.element(managedCopy).toBeChecked();
  await expect.element(localCopy).not.toBeChecked();
  expect(localCopy.element().parentElement?.textContent).toContain('v0.162.0');
  expect(managedCopy.element().parentElement?.textContent).toContain('v0.173.0');
});

it('shows device versions, scopes both tabs and reset to the selected device, and keeps the frame fixed', async () => {
  await page.viewport(1100, 760);
  await mount();
  const dialog = page.getByRole('dialog', { name: 'Codex', exact: true });
  const picker = page.getByTestId('agent-settings-device');
  const frame = () => dialog.element() as HTMLElement;
  expect(frame().offsetWidth).toBe(520);
  expect(frame().offsetHeight).toBe(492);
  await picker.click();
  const localDevice = page.getByRole('menuitem', { name: /This computer/i });
  await expect.element(localDevice).toHaveTextContent('v0.162.0');
  await expect.element(localDevice.getByRole('img', { name: 'New version available' })).toBeVisible();
  const remote = page.getByRole('menuitem', { name: /MacBook Pro/ });
  await expect.element(remote).toHaveTextContent('v0.173.0');
  await expect.element(page.getByRole('menuitem', { name: /Windows PC/ })).toHaveTextContent('Not installed');
  await remote.click();
  await expect.element(page.getByRole('radio', { name: /Managed by Gugu/ })).toBeChecked();
  await page.getByRole('tab', { name: 'Advanced' }).click();
  await expect.element(page.getByRole('textbox', { name: 'Additional parameters' })).toHaveValue('--office');
  fixtures.reset.mockResolvedValueOnce({ extraArgs: '' });
  await page.getByTestId('market-detail-more').click();
  await page.getByRole('menuitem', { name: 'Reset to defaults' }).click();
  await expect.poll(() => fixtures.settings.mock.calls).toEqual([['office', { extraArgs: '' }]]);
  await picker.click();
  await page.getByRole('menuitem', { name: /Windows PC/ }).click();
  await expect.element(page.getByRole('tab', { name: 'Advanced' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: /^Program/ }).click();
  await expect.element(page.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
  expect(frame().offsetHeight).toBe(492);
  expect(dialog.element().textContent).not.toMatch(/Create Agent|Accounts|Terminal configuration/);
});


it('installs an absent managed copy on the selected online device, not on this computer', async () => {
  fixtures.officeLocalOnly = true;
  fixtures.install.mockImplementationOnce(async () => {
    fixtures.officeLocalOnly = false;
    return { success: true };
  });
  await mount();
  await page.getByTestId('agent-settings-device').click();
  await page.getByRole('menuitem', { name: /MacBook Pro/ }).click();
  const managedCopy = page.getByRole('radio', { name: /Managed by Gugu/ });
  await expect.element(page.getByRole('radio', { name: /Installed on this computer/ })).toBeChecked();
  await expect.element(page.getByRole('button', { name: 'Upgrade', exact: true })).not.toBeInTheDocument();
  await page.getByText('Managed by Gugu', { exact: true }).click();
  await expect.element(managedCopy).toBeChecked();
  expect(fixtures.install).toHaveBeenCalledExactlyOnceWith('office', 'codex', 'mise', undefined);
});
