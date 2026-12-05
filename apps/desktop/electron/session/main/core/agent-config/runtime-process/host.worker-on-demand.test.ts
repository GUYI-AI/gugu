/**
 * `agents.list` is answered by this host. A window that only subscribes to it (the home composer's model list)
 * starts no agent-config worker; probing the sign-in starts it, and every cell the worker then reads or a login
 * moves through reaches the subscribed list as the worker publishes it.
 */
import { afterAll, expect, it, vi } from 'vitest';
import {
  agentConfigContract,
  agentConfigRuntimeContract,
  type AuthStatusModelState,
} from '@gugu/session-core/workspace-server';
import { err, ok } from '@gugu/session-shared';
import { createEventStreamHost, createLiveModelHost } from '@gugu/session-wire';
import type { Controller } from '@gugu/session-wire/api';
import { createTestWire } from '@gugu/session-wire/testing';

const state = vi.hoisted(() => ({
  spawns: 0,
  calls: [] as string[],
  exposed: null as null | { source: () => unknown; controllerFor: (source: unknown) => Controller },
}));

const cells = createEventStreamHost(agentConfigRuntimeContract.authCellChanged);
const mcpServers = createLiveModelHost(agentConfigRuntimeContract.mcpServers);
mcpServers.create(undefined, { list: [] });
const signedIn: AuthStatusModelState = { status: { kind: 'authenticated' }, login: null };
const waiting: AuthStatusModelState = {
  status: { kind: 'unauthenticated' },
  login: { methodId: 'login', startedAt: 1, pendingUrl: null, exit: null },
};
// The worker as the host sees it: probing publishes the cell it read; a login publishes its progress.
const worker = createTestWire(agentConfigRuntimeContract, {
  refreshAuthStatus: async ({ providerId }) => {
    state.calls.push('refreshAuthStatus');
    cells.emit(undefined, { providerId, auth: signedIn });
    return ok(signedIn.status);
  },
  startLogin: async ({ providerId }) => {
    state.calls.push('startLogin');
    cells.emit(undefined, { providerId, auth: waiting });
    return ok();
  },
  syncHostDependencyLedger: async () => {
    state.calls.push('syncHostDependencyLedger');
    return ok();
  },
  authCellChanged: cells,
  loginOutput: () => null,
  mcpServers,
  installAgent: { run: async () => err({ type: 'unknown-provider' as const, providerId: 'claude' }) },
});

vi.mock('../../../../../../../../packages/session-wire/src/worker/spawn-worker', () => ({
  spawnWorker: async () => {
    state.spawns++;
    const { createScope } = await import('@gugu/session-wire/util');
    return {
      client: worker.client,
      connection: worker.connection,
      scope: createScope({ label: 'fake-agent-config-worker' }),
      onRestarted: () => () => {},
      dispose: async () => {},
    };
  },
}));
vi.mock('@gugu/session-wire/api', async (importOriginal) => {
  const original = await importOriginal<typeof import('@gugu/session-wire/api')>();
  return {
    ...original,
    exposeWireToWindows: (_deps: unknown, source: () => unknown, controllerFor: (source: unknown) => Controller) => {
      state.exposed = { source, controllerFor };
      return () => {};
    },
  };
});
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent-gugu-test' } }));
vi.mock('@main/lib/logger', () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: () => log };
  return { log };
});
vi.mock('@main/lib/host-ipc', () => ({ getHostIpc: () => ({ ipcMain: {}, createMessageChannel: vi.fn() }) }));
vi.mock('@main/worker-manifest', () => ({ desktopWorkerPath: () => '/unused' }));
vi.mock('@main/harness-worker-host', () => ({ harnessWorkerHost: {} }));
vi.mock('@main/core/agents/connection-endpoint-env', () => ({ connectionProbeProxyEnv: () => ({}) }));
vi.mock('@main/core/agents/agent-run-context', () => ({ resolveLocalAgentRunContext: async () => ({ env: {} }) }));
vi.mock('@main/core/agents/plugin-registry', () => ({
  listPlugins: () => [{ metadata: { id: 'claude', name: 'Claude Code' } }],
  getPlugin: () => ({ capabilities: { subscription: { kind: 'unsupported' } } }),
}));
vi.mock('@main/core/dependencies/host-dependency-ledger', () => ({
  buildHostDependencyLedgerSnapshot: async () => ({ ownedDirs: { ownedNpmRoots: [], ownedShimDirs: [], ownedMiseBinDirs: [] }, entries: [] }),
}));
vi.mock('@main/core/dependencies/dependency-managers', () => ({
  ensureAgentDependenciesProbed: async () => {},
  localDependencyManager: {
    getAll: () => new Map([['claude', { id: 'claude', category: 'agent', status: 'available', version: '2.1.9', path: '/bin/claude', checkedAt: 1 }]]),
    getInstallOptions: () => [],
    onStatusUpdated: { subscribe: () => () => {} },
  },
}));
vi.mock('@main/core/agents/harness-connections', () => ({ isCodexAccountDraft: () => false, harnessLoginConnectionId: (_providerId: string, connectionId?: string) => connectionId }));
vi.mock('@main/core/agents/custom-models', () => ({}));
vi.mock('@main/core/agents/agent-homes', () => ({}));
vi.mock('@main/core/sessions/subscription-sessions-busy', () => ({ connectionFailure: (error: unknown) => ({ type: 'invalid-state', message: String(error) }) }));
vi.mock('@main/core/dependencies/host-dependency-store', () => ({ hostDependencyStore: { onChanged: { subscribe: () => () => {} } } }));

const { exposeAgentConfigRuntimeWire, disposeAgentConfigRuntimeProcess } = await import('./host');

afterAll(async () => {
  await disposeAgentConfigRuntimeProcess().catch(() => {});
  worker.dispose();
});

it('answers agents.list without a worker, and starts one only to probe, passing every login step on', async () => {
  exposeAgentConfigRuntimeWire();
  const { source, controllerFor } = state.exposed!;
  const window = createTestWire(agentConfigContract, controllerFor(await source()));
  const list = window.client.agents.state(undefined, 'list');
  const detach = await list.attach(() => {});

  await vi.waitFor(async () => expect((await list.snapshot()).data.claude.install.status).toBe('available'));
  expect((await list.snapshot()).data.claude.auth.status).toEqual({ kind: 'unknown' });
  expect(state.spawns).toBe(0);

  await expect(window.client.refreshAuthStatus({ providerId: 'claude' })).resolves.toEqual(ok({ kind: 'authenticated' }));
  expect(state.spawns).toBe(1);
  await vi.waitFor(async () => expect((await list.snapshot()).data.claude.auth).toEqual(signedIn));

  // Sign-in in progress, then signed in: each step reaches the list the moment the worker publishes it.
  await window.client.startLogin({ providerId: 'claude', methodId: 'login' });
  await vi.waitFor(async () => expect((await list.snapshot()).data.claude.auth).toEqual(waiting));
  cells.emit(undefined, { providerId: 'claude', auth: signedIn });
  await vi.waitFor(async () => expect((await list.snapshot()).data.claude.auth).toEqual(signedIn));
  expect(state.spawns).toBe(1);
  expect(state.calls).toContain('syncHostDependencyLedger');

  detach();
  window.dispose();
});
