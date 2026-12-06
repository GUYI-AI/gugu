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
    capabilities: { hostDependency: {
      binaryNames: [id],
      companions: [{ id: `${id}-acp`, legs: ['acp'], dependency: { binaryNames: [`${id}-acp`] } }],
    } },
  }),
}));
vi.mock('@main/core/agents/agent-home', () => ({ resolveAgentHomeEnv: async () => ({ HOME_LAYER: 'provider', SHARED: 'home' }) }));
vi.mock('@main/core/pty/pty-env', () => ({ buildAgentEnv: () => ({ SHELL_LAYER: 'shell', SHARED: 'shell' }) }));
vi.mock('@main/core/acp/transport/local-agent-cli', () => ({ resolveLocalAgentCli: io.resolveCli }));
vi.mock('@main/core/agents/acp-bridge', () => ({ resolveHostAcpAdapterEntry: io.resolveAdapter, resolveHostAcpCliVersion: io.probeVersion }));
vi.mock('./harness-connections', () => ({ resolveHarnessConnection: io.resolveConnection }));
vi.mock('./custom-model-run-context', () => ({ resolveCustomModelRunContext: io.resolveCustomModel }));

beforeEach(() => {
  vi.resetAllMocks();
  io.resolveCli.mockImplementation(async (_provider: string, role: string) => `/fixture/${role}`);
  io.resolveAdapter.mockResolvedValue('/fixture/bridge.mjs');
  io.probeVersion.mockResolvedValue('1.2.3');
  io.resolveConnection.mockResolvedValue({});
  io.resolveCustomModel.mockResolvedValue({});
});

it('keeps the primary executable for older ACP sessions and probes the companion with the correct env layers', async () => {
  const context = await resolveLocalAgentRunContext('antigravity', { role: 'acp' });

  expect(io.resolveCli.mock.calls).toEqual([['antigravity', 'acp'], ['antigravity', 'primary']]);
  expect(io.resolveAdapter).toHaveBeenCalledExactlyOnceWith('antigravity', 'acp', context.cli, {
    SHELL_LAYER: 'shell', SHARED: 'pinned', PINNED: 'set',
  }, undefined);
  expect(io.probeVersion).toHaveBeenCalledExactlyOnceWith('antigravity', context.cli, {
    SHELL_LAYER: 'shell', HOME_LAYER: 'provider', SHARED: 'pinned', PINNED: 'set',
  });
  expect(context).toMatchObject({
    cli: { kind: 'resolved', path: '/fixture/acp' }, programs: { antigravity: '/fixture/primary' },
    acpAdapterEntry: '/fixture/bridge.mjs', cliVersion: '1.2.3', extraArgs: ['--first', 'second'],
  });
});

it('combines connection and model env removals and keeps launch args when version probing fails', async () => {
  io.probeVersion.mockRejectedValue(new Error('unavailable'));
  io.resolveConnection.mockResolvedValue({ unsetEnv: ['ACCOUNT_OLD'], configRootEnv: { SHARED: 'connection' } });
  io.resolveCustomModel.mockResolvedValue({ unsetEnv: ['MODEL_OLD'], extraArgs: ['--model', 'fixture'] });

  const context = await resolveLocalAgentRunContext('codex', { role: 'tui', sessionId: 'fork', sourceSessionId: 'source', cwd: '/repo' });

  expect(io.resolveCli.mock.calls).toEqual([['codex', 'tui']]);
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

it('marks a CLI the resolver proved absent as missing, and any other resolution failure as not', async () => {
  const { HarnessNotInstalledError } = await import('@main/core/sessions/impl/resolve-agent-executable');
  io.resolveCli.mockRejectedValue(new HarnessNotInstalledError('antigravity', 'agy', 'Could not resolve harness "agy" before spawn.'));
  expect((await resolveLocalAgentRunContext('antigravity', { role: 'acp' })).cli).toEqual({
    kind: 'unresolved', message: 'antigravity not installed: Could not resolve harness "agy" before spawn.', missing: true,
  });
  io.resolveCli.mockRejectedValue(new Error('runtime too old'));
  expect((await resolveLocalAgentRunContext('antigravity', { role: 'acp' })).cli).toEqual({ kind: 'unresolved', message: 'runtime too old' });
});
