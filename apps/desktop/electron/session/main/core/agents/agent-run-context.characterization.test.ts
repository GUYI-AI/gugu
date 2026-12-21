import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
  selection: vi.fn(),
  install: vi.fn(),
  compatibility: vi.fn(),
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
vi.mock('../dependencies/host-dependency-store', () => ({ hostDependencyStore: { getSelection: io.selection } }));
vi.mock('../acp/transport/local-launch-probe', () => ({ localLaunchProbeContext: {} }));
vi.mock('./agent-installs', () => ({ installAgent: io.install }));
vi.mock('./session-runtime-compatibility', async original => ({
  ...await original<typeof import('./session-runtime-compatibility')>(),
  resolveSessionRuntimeCompatible: io.compatibility,
}));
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

it('combines connection and model env removals and keeps launch args when the version is unknown', async () => {
  io.probeVersion.mockResolvedValue(undefined);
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

it('marks a CLI the resolver proved absent as missing, and any other resolution failure as not', async () => {
  const { HarnessNotInstalledError } = await import('@main/core/sessions/impl/resolve-agent-executable');
  io.resolveCli.mockRejectedValue(new HarnessNotInstalledError('antigravity', 'agy', 'Could not resolve harness "agy" before spawn.'));
  expect((await resolveLocalAgentRunContext('antigravity', { role: 'acp' })).cli).toEqual({
    kind: 'unresolved', message: 'antigravity not installed: Could not resolve harness "agy" before spawn.', code: 'harness-not-installed',
  });
  io.resolveCli.mockRejectedValue(new Error('runtime too old'));
  expect((await resolveLocalAgentRunContext('antigravity', { role: 'acp' })).cli).toEqual({ kind: 'unresolved', message: 'runtime too old' });
});

it('keeps the missing CLI code through ACP instead of fabricating a filesystem error', async () => {
  const { HarnessNotInstalledError } = await import('@main/core/sessions/impl/resolve-agent-executable');
  const { resolveLocalAcpSpawnContext } = await import('../acp/transport/local-acp-process-host');
  const { resolveHarnessModelCatalogSpawn } = await import('./harness-model-catalog-wiring');
  const { probeHarnessModelCatalog, setAcpSpawnResolver } = await import('./harness-model-catalog');
  io.resolveCli.mockRejectedValue(new HarnessNotInstalledError('opencode', 'opencode'));
  await expect(resolveLocalAcpSpawnContext('opencode')).rejects.toMatchObject({ code: 'harness-not-installed' });
  setAcpSpawnResolver(resolveHarnessModelCatalogSpawn);
  try {
    expect((await probeHarnessModelCatalog('opencode', 'acp')).kind).toBe('not-installed');
  } finally {
    setAcpSpawnResolver(async () => null);
  }
});

it('offers retry rather than installation when a catalog input is missing before spawn', async () => {
  const { resolveHarnessModelCatalogSpawn } = await import('./harness-model-catalog-wiring');
  const { probeHarnessModelCatalog, setAcpSpawnResolver } = await import('./harness-model-catalog');
  const { harnessCatalogNotice } = await import('@renderer/features/sessions/session-config/harness-model-field');
  const directory = await mkdtemp(join(tmpdir(), 'catalog-input-'));
  io.compatibility.mockImplementation(() => readFile(join(directory, 'missing.json')));
  setAcpSpawnResolver(resolveHarnessModelCatalogSpawn);
  try {
    const state = await probeHarnessModelCatalog('opencode', 'acp');
    const notice = harnessCatalogNotice(state, 'OpenCode', key => key);
    expect([state.kind, notice?.key, notice?.action]).toEqual(['unavailable', 'harnessCatalog.unavailable', 'retry']);
    expect(notice?.detail).toContain('missing.json');
  } finally {
    setAcpSpawnResolver(async () => null);
    await rm(directory, { recursive: true, force: true });
  }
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

const managedCodex = '/fixture/managed/codex';

it('can start ACP offline on lone 0.145, then both use the managed winner after TUI installation and preserve account/config', async () => {
  const { SessionRuntimeCompatibilityError } = await import('./session-runtime-compatibility');
  io.selection.mockResolvedValue({ kind: 'auto', registry: 'fixture-registry' });
  io.resolveConnection.mockResolvedValue({
    connectionId: 'synthetic', credentialEnv: { FAKE_LOGIN: 'not-a-credential' }, configRootEnv: { CODEX_HOME: '/fixture/config' },
  });
  io.compatibility.mockImplementation(async ({ executable, surface }) => {
    if (surface === 'app-server' && executable !== managedCodex) throw new SessionRuntimeCompatibilityError({
      code: 'runtime-version-unsupported', providerId: 'codex', surface, installedVersion: '0.145.0', supportedFloor: '0.156.0',
    });
  });
  io.install.mockResolvedValue({ success: true });
  io.install.mockRejectedValueOnce(new Error('network unavailable'));
  const chat = await resolveLocalAgentRunContext('codex', { role: 'acp', startRuntime: {} });
  expect(chat.cli).toEqual({ kind: 'resolved', path: '/fixture/codex' });
  expect(io.install).not.toHaveBeenCalled();
  io.install.mockReset().mockImplementation(async () => {
    io.resolveCli.mockResolvedValue(managedCodex);
    return { success: true };
  });
  const terminal = await resolveLocalAgentRunContext('codex', { role: 'tui', startRuntime: {} });
  expect(terminal).toMatchObject({
    cli: { kind: 'resolved', path: managedCodex },
    connectionId: chat.connectionId, credentialEnv: chat.credentialEnv, configRootEnv: chat.configRootEnv,
  });
  expect(io.install).toHaveBeenCalledExactlyOnceWith('codex', 'mise', 'fixture-registry', { keepSelection: true, signal: undefined });
  expect((await resolveLocalAgentRunContext('codex', { role: 'acp', startRuntime: {} })).cli).toEqual(terminal.cli);
  expect(io.install).toHaveBeenCalledTimes(1);
});

it.each([1, 127])('replaces a broken automatic Codex whose version probe exits %i without a version', async (code) => {
  const { SessionRuntimeCompatibilityError } = await import('./session-runtime-compatibility');
  io.selection.mockResolvedValue(null);
  io.compatibility.mockRejectedValueOnce(new SessionRuntimeCompatibilityError({
    code: 'runtime-version-probe-failed', providerId: 'codex', surface: 'acp', installedVersion: null,
    probe: { executable: '/fixture/codex', args: ['--version'], errno: null, pathEnv: null, failure: 'failed', output: 'missing runtime' },
    cause: Object.assign(new Error('missing runtime'), { code, stderr: 'missing runtime', stdout: '' }),
  }));
  io.install.mockImplementation(async () => {
    io.resolveCli.mockResolvedValue(managedCodex);
    return { success: true };
  });
  const result = await resolveLocalAgentRunContext('codex', { role: 'acp', startRuntime: { preflightOnly: true } });
  expect(result.cli).toEqual({ kind: 'resolved', path: managedCodex });
  expect(io.install).toHaveBeenCalledExactlyOnceWith('codex', 'mise', undefined, { keepSelection: true, signal: undefined });
  expect(io.compatibility).toHaveBeenLastCalledWith(expect.objectContaining({ executable: managedCodex }));
});

it.each(['EACCES', 'EPERM'])('does not change Codex on a permission failure (%s)', async (errno) => {
  const { SessionRuntimeCompatibilityError } = await import('./session-runtime-compatibility');
  const failure = new SessionRuntimeCompatibilityError({
    code: 'runtime-version-probe-failed', providerId: 'codex', surface: 'acp', installedVersion: null,
    probe: { executable: '/fixture/codex', args: ['--version'], errno, pathEnv: null, failure: 'denied', output: null },
  });
  io.compatibility.mockRejectedValueOnce(failure);
  await expect(resolveLocalAgentRunContext('codex', { role: 'acp', startRuntime: {} })).rejects.toBe(failure);
  expect(io.install).not.toHaveBeenCalled();
});

it.each(['acp', 'tui'] as const)('keeps explicit managed and explicit custom choices during %s start', async (role) => {
  for (const selection of [{ kind: 'method', method: 'mise' }, { kind: 'pinned', realpath: '/fixture/custom/codex' }]) {
    const path = selection.kind === 'method' ? managedCodex : selection.realpath;
    io.selection.mockResolvedValue(selection);
    io.resolveCli.mockResolvedValue(path);
    expect((await resolveLocalAgentRunContext('codex', { role, startRuntime: {} })).cli).toEqual({ kind: 'resolved', path });
  }
  expect(io.install).not.toHaveBeenCalled();
  expect(io.compatibility).not.toHaveBeenCalled();
});

it.each([['reading', {role:'primary' as const}], ['model menu', {role:'acp' as const}], ['login', {role:'acp' as const,forLogin:true}]])(
  'does not install or activate a runtime during %s',
  async (_action, options) => {
    io.resolveCli.mockResolvedValue('/fixture/old-codex');
    await resolveLocalAgentRunContext('codex', options);
    expect(io.install).not.toHaveBeenCalled();
    expect(io.compatibility).not.toHaveBeenCalled();
  },
);

it('reports installation failure rather than starting the old binary; permission and cancellation are not fallback', async () => {
  const { SessionRuntimeCompatibilityError } = await import('./session-runtime-compatibility');
  const tooOld = new SessionRuntimeCompatibilityError({
    code: 'runtime-version-unsupported', providerId: 'codex', surface: 'acp', installedVersion: '0.120.0', supportedFloor: '0.136.0',
  });
  io.compatibility.mockRejectedValue(tooOld);
  io.install.mockResolvedValue({ success: false, error: { type: 'permission-denied' } });
  await expect(resolveLocalAgentRunContext('codex', { role: 'acp', startRuntime: {} })).rejects.toThrow('permission denied');
  expect(io.install).toHaveBeenCalledTimes(1);
  io.compatibility.mockRejectedValue(new Error('could not authenticate fixture account'));
  await expect(resolveLocalAgentRunContext('codex', { role: 'acp', startRuntime: {} })).rejects.toThrow('authenticate');
  const stopped = AbortSignal.abort(new Error('abandoned by owner'));
  io.compatibility.mockRejectedValue(tooOld);
  await expect(resolveLocalAgentRunContext('codex', { role: 'acp', startRuntime: { signal: stopped } })).rejects.toThrow('abandoned by owner');
  expect(io.install).toHaveBeenCalledTimes(1);
});

it.each(['0.145.0', '0.156.0'])('uses the same known managed winner over local %s in both real starts and read paths', async () => {
  io.resolveCli.mockResolvedValue(managedCodex); // the inventory-derived choice, not inferred by the surface
  for (const role of ['acp', 'tui'] as const) {
    expect((await resolveLocalAgentRunContext('codex', { role, startRuntime: {} })).cli).toEqual({ kind: 'resolved', path: managedCodex });
    expect((await resolveLocalAgentRunContext('codex', { role })).cli).toEqual({ kind: 'resolved', path: managedCodex });
  }
  expect(io.compatibility.mock.calls.map(([input]) => [input.surface, input.executable])).toEqual([
    ['acp', managedCodex], ['app-server', managedCodex],
  ]);
  expect(io.install).not.toHaveBeenCalled();
});

it('prepares the binary before create validation without even resolving an account or an adapter', async () => {
  await resolveLocalAgentRunContext('codex', { role: 'tui', startRuntime: { preflightOnly: true } });
  expect(io.compatibility).toHaveBeenCalledWith(expect.objectContaining({ surface: 'app-server' }));
  expect(io.resolveAdapter).not.toHaveBeenCalled();
  expect(io.resolveConnection).not.toHaveBeenCalled();
});

it('rereads the installed Codex comparison on each real creation or startup, not on primary reads', async () => {
  let nativeVersion = 178;
  let detected = nativeVersion;
  io.resolveCli.mockImplementation(async (_provider: string, launch?: boolean) => {
    if (launch) detected = nativeVersion;
    return detected >= 177 ? '/fixture/local/codex' : '/fixture/managed/codex';
  });
  io.compatibility.mockResolvedValue({});
  const create = () => resolveLocalAgentRunContext('codex', { role: 'tui', startRuntime: { preflightOnly: true } });
  expect((await create()).cli).toEqual({ kind: 'resolved', path: '/fixture/local/codex' });
  nativeVersion = 160;
  expect((await resolveLocalAgentRunContext('codex', { role: 'primary', forLogin: true })).cli)
    .toEqual({ kind: 'resolved', path: '/fixture/local/codex' });
  expect((await create()).cli).toEqual({ kind: 'resolved', path: '/fixture/managed/codex' });
  expect((await resolveLocalAgentRunContext('codex', { role: 'acp', startRuntime: {} })).cli)
    .toEqual({ kind: 'resolved', path: '/fixture/managed/codex' });
  expect(io.resolveCli.mock.calls).toEqual([['codex', true], ['codex'], ['codex', true], ['codex', true]]);
  expect(io.install).not.toHaveBeenCalled();
});

it.each(['codex', 'claude', 'antigravity'])('uses the %s custom model without resolving an unrelated subscription', async provider => {
  io.resolveConnection.mockRejectedValue(new Error('Terminal signed out'));
  io.resolveCustomModel.mockResolvedValue({
    customModel: { endpoint: 'https://model.invalid', model: 'example' }, connectionId: 'custom',
    credentialEnv: { MODEL_CREDENTIAL: 'fixture' }, unsetEnv: ['TERMINAL_SETTING'],
  });
  const context = await resolveLocalAgentRunContext(provider, { role: 'acp', sessionId: 'fork', sourceSessionId: 'source' });
  expect(context).toMatchObject({
    connectionId: 'custom', credentialEnv: { MODEL_CREDENTIAL: 'fixture' }, unsetEnv: ['TERMINAL_SETTING'],
    configRootEnv: { HOME_LAYER: 'provider' },
  });
  expect(io.resolveConnection).not.toHaveBeenCalled();
});
