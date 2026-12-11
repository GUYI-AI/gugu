import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { resolveLocalAgentRunContext } from './agent-run-context';

const io = vi.hoisted(() => ({
  resolveCli: vi.fn(),
  resolveAdapter: vi.fn(),
  probeVersion: vi.fn(),
  resolveConnection: vi.fn(),
  resolveCustomModel: vi.fn(),
}));

vi.mock('./agent-spawn-env', () => ({
  pinnedEnv: () => ({ PINNED: 'set', SHARED: 'pinned' }),
  readProviderSettings: async () => ({ env: { SHARED: 'settings' }, extraArgs: '  --first   second  ' }),
}));
vi.mock('@main/core/agents/plugin-registry', () => ({
  getPlugin: (id: string) => ({
    metadata: { id },
    capabilities: { hostDependency: { binaryNames: [id] }, acp: { kind: 'supported' } },
    behavior: { acp: {} },
  }),
}));
vi.mock('@main/db/client', () => ({ db: {} }));
vi.mock('../../../../foundation/lib/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../foundation/lib/logger')>();
  return {
    ...actual,
    // The product's red path logs the selection details. Test only its returned verdict.
    createLogger: (...args: Parameters<typeof actual.createLogger>) =>
      args[0] === 'harness-model-catalog' ? { info: vi.fn(), warn: vi.fn() } : actual.createLogger(...args),
  };
});
vi.mock('@main/core/agents/agent-home', () => ({ resolveAgentHomeEnv: async () => ({ HOME_LAYER: 'provider', SHARED: 'home' }) }));
vi.mock('@main/core/pty/pty-env', () => ({ buildAgentEnv: () => ({ SHELL_LAYER: 'shell', SHARED: 'shell' }) }));
vi.mock('@main/core/acp/transport/local-agent-cli', () => ({ resolveLocalAgentCli: io.resolveCli }));
vi.mock('@main/core/agents/acp-bridge', () => ({ resolveHostAcpAdapterEntry: io.resolveAdapter, resolveHostAcpCliVersion: io.probeVersion }));
vi.mock('./harness-connections', () => ({ resolveHarnessConnection: io.resolveConnection }));
vi.mock('./custom-model-run-context', () => ({ resolveCustomModelRunContext: io.resolveCustomModel }));

beforeEach(() => {
  vi.resetAllMocks();
  io.resolveCli.mockImplementation(async (provider: string) => `/fixture/${provider}`);
  io.resolveAdapter.mockResolvedValue('/fixture/bridge.mjs');
  io.probeVersion.mockResolvedValue('1.2.3');
  io.resolveConnection.mockResolvedValue({});
  io.resolveCustomModel.mockResolvedValue({});
});

it('resolves the executable once and probes it with the correct env layers', async () => {
  const context = await resolveLocalAgentRunContext('antigravity', { role: 'acp' });

  expect(io.resolveCli.mock.calls).toEqual([['antigravity']]);
  expect(io.resolveAdapter).toHaveBeenCalledExactlyOnceWith('antigravity', 'acp', context.cli, {
    SHELL_LAYER: 'shell', SHARED: 'pinned', PINNED: 'set',
  }, undefined);
  expect(io.probeVersion).toHaveBeenCalledExactlyOnceWith('antigravity', context.cli, {
    SHELL_LAYER: 'shell', HOME_LAYER: 'provider', SHARED: 'pinned', PINNED: 'set',
  });
  expect(context).toMatchObject({
    cli: { kind: 'resolved', path: '/fixture/antigravity' },
    acpAdapterEntry: '/fixture/bridge.mjs', cliVersion: '1.2.3', extraArgs: ['--first', 'second'],
  });
});

it('combines connection and model env removals and keeps launch args when version probing fails', async () => {
  io.probeVersion.mockRejectedValue(new Error('unavailable'));
  io.resolveConnection.mockResolvedValue({ unsetEnv: ['ACCOUNT_OLD'], configRootEnv: { SHARED: 'connection' } });
  io.resolveCustomModel.mockResolvedValue({ unsetEnv: ['MODEL_OLD'], extraArgs: ['--model', 'fixture'] });

  const context = await resolveLocalAgentRunContext('codex', { role: 'tui', sessionId: 'fork', sourceSessionId: 'source', cwd: '/repo' });

  expect(io.resolveCli.mock.calls).toEqual([['codex']]);
  expect(io.resolveCustomModel).toHaveBeenCalledExactlyOnceWith('codex', 'fork', 'source', false, {
    cwd: '/repo', env: { SHELL_LAYER: 'shell', HOME_LAYER: 'provider', SHARED: 'home' },
  });
  expect(context).toMatchObject({
    unsetEnv: ['ACCOUNT_OLD', 'MODEL_OLD'], configRootEnv: { HOME_LAYER: 'provider', SHARED: 'connection' },
    extraArgs: ['--first', 'second', '--model', 'fixture'], connectionArgs: ['--model', 'fixture'],
  });
  expect(context).not.toHaveProperty('cliVersion');
  expect(context).not.toHaveProperty('programs');
});

it('does not name Gugu’s root for an account kept on the CLI’s own default root', async () => {
  io.resolveConnection.mockResolvedValue({ unsetEnv: ['HOME_LAYER'] });
  const context = await resolveLocalAgentRunContext('claude', { role: 'primary', account: true });
  expect(io.resolveConnection).toHaveBeenCalledWith('claude', expect.objectContaining({ account: true }));
  expect(context.configRootEnv).not.toHaveProperty('HOME_LAYER');
});

it('marks a CLI the resolver proved absent as missing, and any other resolution failure as not', async () => {
  const { HarnessNotInstalledError } = await import('@main/core/sessions/impl/resolve-agent-executable');
  io.resolveCli.mockRejectedValue(new HarnessNotInstalledError('antigravity', 'agy', 'Could not resolve harness "agy" before spawn.'));
  expect((await resolveLocalAgentRunContext('antigravity', { role: 'acp' })).cli).toEqual({
    kind: 'unresolved', message: 'antigravity not installed: Could not resolve harness "agy" before spawn.', code: 'harness-not-installed',
  });
  io.resolveCli.mockRejectedValue(new Error('runtime too old'));
  expect((await resolveLocalAgentRunContext('antigravity', { role: 'acp' })).cli).toEqual({ kind: 'unresolved', message: 'runtime too old' });
});

it('keeps an unavailable selected command distinct from an uninstalled harness in the real catalog probe', async () => {
  const { LocalExecutionContext } = await import('@main/core/execution-context/local-execution-context');
  const { resolveAgentExecutable } = await import('@main/core/sessions/impl/resolve-agent-executable');
  const { resolveHarnessModelCatalogSpawn } = await import('./harness-model-catalog-wiring');
  const { probeHarnessModelCatalog, setAcpSpawnResolver } = await import('./harness-model-catalog');
  const { harnessCatalogNotice } = await import('@renderer/features/sessions/session-config/harness-model-field');
  const directory = await mkdtemp(join(tmpdir(), 'selected-command-'));
  try {
    const command = join(directory, 'never-created-wrapper');
    io.resolveCli.mockImplementation((providerId: string) => resolveAgentExecutable({
      providerId,
      binaryName: 'opencode',
      ctx: new LocalExecutionContext(),
      hostDependencyStore: {
        getSelection: async () => ({ kind: 'cli', command }),
        setSelection: async () => {},
      },
    }));
    setAcpSpawnResolver(resolveHarnessModelCatalogSpawn);
    const state = await probeHarnessModelCatalog('opencode', 'acp');
    const notice = harnessCatalogNotice(state, 'OpenCode', (key) => key);
    expect({ state: state.kind, notice: notice?.key, action: notice?.action }).toEqual({
      state: 'unavailable', notice: 'harnessCatalog.unavailable', action: 'retry',
    });
    expect(notice?.detail).toContain(`selected command "${command}" was not found`);
  } finally {
    setAcpSpawnResolver(async () => null);
    await rm(directory, { recursive: true, force: true });
  }
});
