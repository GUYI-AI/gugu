import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  manager: { platform: 'macos', get: vi.fn(), probe: vi.fn(), isPathResolutionConsistent: vi.fn(), getHostDependency: vi.fn(), install: vi.fn() },
  ensureProbed: vi.fn(),
  buildPayload: vi.fn(),
  targetCatalog: vi.fn(),
  defaultCatalog: vi.fn(),
  wireCatalog: vi.fn(),
}));

vi.mock('../dependencies/dependency-managers', () => ({
  getDependencyManager: async () => mocks.manager,
  ensureAgentDependenciesProbed: mocks.ensureProbed,
}));
vi.mock('./agent-payload-builder', () => ({
  buildAgentPayload: mocks.buildPayload,
  buildAgentIconMap: vi.fn(),
  buildAgentMetadataList: vi.fn(),
  buildManagementAgentPayloads: vi.fn(),
  buildAgentPayloads: vi.fn(),
  pluginInstallationStatus: vi.fn(),
  toAgentInstallationStatus: vi.fn(),
}));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('@main/core/sessions/impl/resolve-agent-executable', () => ({
  clearResolvedPathCache: vi.fn(), HarnessNotInstalledError: class HarnessNotInstalledError extends Error {},
}));
vi.mock('./session-runtime-compatibility', () => ({ clearRuntimeVersionProbeCache: vi.fn() }));
vi.mock('../dependencies/host-dependency-store', () => ({ hostDependencyStore: { setSelection: vi.fn() } }));
vi.mock('../settings/provider-settings-service', () => ({ providerOverrideSettings: {} }));
vi.mock('./harness-model-catalog', () => ({ lookupHarnessModelCatalog: mocks.defaultCatalog, probeHarnessModelCatalog: mocks.targetCatalog }));
vi.mock('./harness-model-catalog-wiring', () => ({ wireHarnessModelCatalog: mocks.wireCatalog }));

import { agentsController } from './controller';
import { hasAgentInstallsInProgress } from './install-progress-ledger';
import { lookupHarnessModelCatalog } from './harness-model-catalog';
import { setPlatformModelGate } from './platform-model-catalog-hook';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.manager.isPathResolutionConsistent.mockResolvedValue(false);
  mocks.ensureProbed.mockResolvedValue(undefined);
});

describe('single registered harness queries', () => {
  it('reads the exact selected model without replacing the default catalog', async () => {
    const catalog = { kind: 'ready', selected: 'other-native-model', models: [], efforts: [], selectedEffort: null };
    mocks.targetCatalog.mockResolvedValue(catalog);
    await expect(agentsController.targetModelCatalog('codex', 'acp', 'other-native-model')).resolves.toBe(catalog);
    expect(mocks.targetCatalog).toHaveBeenCalledExactlyOnceWith('codex', 'acp', 'other-native-model', undefined, undefined);
    expect(mocks.defaultCatalog).not.toHaveBeenCalled();
    expect(mocks.wireCatalog).toHaveBeenCalledOnce();
    expect(mocks.ensureProbed).toHaveBeenCalledWith(mocks.manager);
  });
  it('probes the exact Codex subscription connection encoded in a model choice', async () => {
    await agentsController.targetModelCatalog('codex', 'acp', 'subscription:work:gpt-6-luna');
    expect(mocks.targetCatalog).toHaveBeenCalledExactlyOnceWith('codex', 'acp', 'gpt-6-luna', undefined, 'work');
    expect(mocks.defaultCatalog).not.toHaveBeenCalled();
  });
  it('rejects an empty target instead of probing the default model', async () => {
    await expect(agentsController.targetModelCatalog('codex', 'acp', '')).rejects.toThrow('A target model is required');
    expect(mocks.targetCatalog).not.toHaveBeenCalled();
  });
  it.each(['success', 'failure', 'throw', 'cancel'] as const)('releases installation activity on %s', async outcome => {
    const pending = Promise.withResolvers<{ success: boolean; error?: { type: 'cancelled' } }>();
    mocks.manager.install.mockReturnValue(pending.promise);
    const installing = agentsController.install('claude');
    const settled = installing.catch(error => error);
    await vi.waitFor(() => expect(mocks.manager.install).toHaveBeenCalled());
    expect(hasAgentInstallsInProgress()).toBe(true);
    if (outcome === 'throw') pending.reject(new Error('download failed'));
    else {
      if (outcome === 'cancel') await agentsController.cancelInstall('claude');
      pending.resolve(outcome === 'success' ? { success: true } : { success: false, error: { type: 'cancelled' } });
    }
    await settled;
    expect(hasAgentInstallsInProgress()).toBe(false);
  });
  it('joins an install that is already running, so a window opened again sees it finish', async () => {
    mocks.manager.install.mockClear();
    const pending = Promise.withResolvers<{ success: boolean; error: { type: 'cancelled' } }>();
    mocks.manager.install.mockReturnValue(pending.promise);
    const first = agentsController.install('claude');
    const second = agentsController.install('claude');
    await vi.waitFor(() => expect(mocks.manager.install).toHaveBeenCalled());
    const result = { success: false, error: { type: 'cancelled' } } as const;
    pending.resolve(result);
    expect(await Promise.all([first, second])).toEqual([result, result]);
    expect(mocks.manager.install).toHaveBeenCalledTimes(1);
  });
  it('waits for a withheld harness probe before building its installation payload', async () => {
    const probe = Promise.withResolvers<void>();
    mocks.manager.probe.mockReturnValue(probe.promise);
    mocks.buildPayload.mockResolvedValue({ id: 'gemini', status: 'available' });

    const result = agentsController.get('gemini');
    await vi.waitFor(() => expect(mocks.manager.probe).toHaveBeenCalledWith(
      'gemini', { waitForInstallations: true },
    ));
    expect(mocks.buildPayload).not.toHaveBeenCalled();
    probe.resolve();
    await expect(result).resolves.toMatchObject({ id: 'gemini', status: 'available' });
  });

  it('reuses the shared inventory for an offered harness', async () => {
    await agentsController.get('claude');
    expect(mocks.ensureProbed).toHaveBeenCalledWith(mocks.manager);
    expect(mocks.manager.probe).not.toHaveBeenCalled();
    expect(mocks.buildPayload).toHaveBeenCalledWith('claude', 'macos', mocks.manager, expect.any(Function));
  });

  it('does not repeat a consistent withheld probe when status events refetch the row', async () => {
    mocks.manager.isPathResolutionConsistent.mockResolvedValueOnce(false).mockResolvedValue(true);
    await agentsController.get('gemini');
    await agentsController.get('gemini');
    expect(mocks.manager.probe).toHaveBeenCalledTimes(1);
  });
});

// C-3: the composer reads whether the Gugu group is offered from this answer (the host's own gate), ❌ a renderer copy.
describe('modelCatalog carries the Gugu group gate', () => {
  beforeEach(() => {
    mocks.ensureProbed.mockResolvedValue(undefined);
    vi.mocked(lookupHarnessModelCatalog).mockResolvedValue({ state: { kind: 'unknown' }, refreshing: true });
  });

  it("answers the gate the host installed, for the engine and leg asked, with its reason when it withholds the group", async () => {
    const gate = vi.fn((query: { providerId: string; surface: 'acp' | 'tui' }) =>
      query.surface === 'acp' ? 'gugu-models:runtime-not-connected' : null);
    setPlatformModelGate(gate);
    await expect(agentsController.modelCatalog('claude', 'acp')).resolves.toEqual({
      state: { kind: 'unknown' }, refreshing: true, gugu: { offered: false, reason: 'gugu-models:runtime-not-connected' },
    });
    await expect(agentsController.modelCatalog('claude', 'tui')).resolves.toMatchObject({ gugu: { offered: true } });
    expect(gate).toHaveBeenCalledWith({ providerId: 'claude', surface: 'acp' });
  });

  it('a host that has not installed the gate cannot say: not offered, not ready', async () => {
    setPlatformModelGate(null);
    await expect(agentsController.modelCatalog('claude', 'acp')).resolves.toMatchObject({
      gugu: { offered: false, reason: 'gugu-models:host-not-ready' },
    });
  });
});
