// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AuthStatusModelState } from '@gugu/session-core/workspace-server/agent-config';
import type { AgentPayload, AgentProgramStatus } from '@shared/core/agents/agent-payload';
import type { UserArgs } from '@renderer/lib/modal/modal-provider';
import { useAgentSignIn } from '@renderer/features/settings/agents-page/use-agent-sign-in';

const calls = vi.hoisted(() => ({
  show: vi.fn<(payload: UserArgs<'agentSignInModal'>) => void>(),
  refresh: vi.fn(async () => {}),
  probe: vi.fn(),
  tag: vi.fn(),
  agentReadings: vi.fn(),
  models: vi.fn(),
  credentials: vi.fn(),
  auths: [] as AuthStatusModelState[],
}));

const remoteDevice = { deviceId: 'remote-device', deviceLabel: 'Remote machine' };
vi.mock('@renderer/features/library/library-host', () => ({ useLibraryHost: () => ({ remote: remoteDevice }) }));
vi.mock('@renderer/features/settings/subscriptions/subscription-queries', () => ({ SUBSCRIPTIONS: 'subscriptions' }));
vi.mock('@/lib/replica', () => ({ refreshTag: calls.tag }));
vi.mock('@renderer/lib/modal/modal-surface', () => ({ useSurfaceModal: () => calls.show }));
vi.mock('@renderer/lib/stores/use-agent-auth-status', () => ({
  useAgentAuthStatuses: (...args: unknown[]) => {
    calls.probe(...args);
    return { auths: calls.auths, refresh: calls.refresh };
  },
}));
vi.mock('@renderer/lib/stores/use-harness-model-catalog', () => ({ forceRefreshHarnessModelCatalog: calls.models }));
vi.mock('@renderer/lib/stores/agent-replicas', () => ({
  refreshAgentReadings: calls.agentReadings,
  harnessModelCredential: { refresh: calls.credentials },
}));

const agent: AgentPayload = {
  id: 'sample-provider', name: 'Sample Provider', description: '', websiteUrl: '', installDocs: null,
  icon: { kind: 'svg', variants: [] },
  capabilities: {
    auth: {
      kind: 'supported',
      methods: [{ kind: 'cli-login', id: 'main-login', name: 'Main login', args: ['auth', 'login'], headlessArgs: ['device-login'] }],
      vendorKey: { envVars: ['TEST_VENDOR_KEY'], unsetEnv: [] },
      programs: { companion: { methods: [{ kind: 'acp-authenticate', id: 'companion-login', name: 'Companion login', methodId: 'login' }] } },
    },
    acp: { kind: 'none' }, hostDependency: { updates: { kind: 'none' } },
    models: { kind: 'none' }, effort: { kind: 'none' }, prompt: { kind: 'none' }, sessions: { kind: 'none' },
    autoApprove: { kind: 'none' }, hooks: { kind: 'none' }, mcp: { kind: 'none' }, plugins: { kind: 'none' },
  },
  status: 'available', reading: 'installed', version: null, latestVersion: null, updateAvailable: false,
  command: '/example/bin/sample', installations: [], used: { kind: 'auto' }, usedId: 'auto', installOptions: [],
  settings: { value: {}, defaults: {}, overrides: {} },
};

function program(dependencyId: string, leg: 'tui' | 'acp'): AgentProgramStatus {
  return {
    dependencyId, name: dependencyId, binaryName: dependencyId, legs: [leg],
    reading: 'installed', status: 'available', version: null, managed: false, managedVersion: null, managedUpdateAvailable: false,
  };
}

let root: ReturnType<typeof createRoot>;
let previousActEnvironment: boolean | undefined;
const reactEnvironment: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } = globalThis;

beforeEach(() => {
  vi.clearAllMocks();
  calls.auths = [];
  previousActEnvironment = reactEnvironment.IS_REACT_ACT_ENVIRONMENT;
  reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  reactEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

async function renderSignIn(payload: AgentPayload, options?: Parameters<typeof useAgentSignIn>[1]) {
  const read = vi.fn<(result: ReturnType<typeof useAgentSignIn>) => void>();
  function Probe() {
    read(useAgentSignIn(payload, options));
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  return read.mock.lastCall![0];
}

it('opens the library machine and refreshes readings there on either modal outcome', async () => {
  const { openSignIn } = await renderSignIn(agent, { probe: false });
  expect(calls.probe).toHaveBeenLastCalledWith(agent.id, [undefined], { machine: 'remote-device', probe: false });
  openSignIn();
  const modal = calls.show.mock.lastCall![0];
  expect(modal).toMatchObject({
    providerId: agent.id, providerName: agent.name, connectionId: 'native', steps: [{ methodId: 'main-login' }],
    remote: { ...remoteDevice, headless: true, command: 'sample auth login' },
  });
  modal.onSuccess?.(undefined);
  modal.onClose?.();
  expect(calls.refresh).toHaveBeenCalledTimes(2);
  expect(calls.agentReadings.mock.calls).toEqual([['remote-device'], ['remote-device']]);
  expect(calls.tag.mock.calls).toEqual([['subscriptions', 'remote-device', agent.id], ['subscriptions', 'remote-device', agent.id]]);
  expect(calls.models).not.toHaveBeenCalled();
});

it('opens the local main program and forces its catalog and credential readings on close', async () => {
  const { openSignIn } = await renderSignIn(agent, { remote: null });
  expect(calls.probe).toHaveBeenLastCalledWith(agent.id, [undefined], { machine: null });
  openSignIn();
  const modal = calls.show.mock.lastCall![0];
  expect(modal.steps).toEqual([{ methodId: 'main-login', transport: 'terminal' }]);
  expect(modal.remote).toBeUndefined();
  modal.onClose?.();
  expect(calls.refresh).toHaveBeenCalledTimes(1);
  expect(calls.tag).toHaveBeenCalledWith('subscriptions', null, agent.id);
  expect(calls.models).toHaveBeenCalledWith(agent.id);
  expect(calls.credentials).toHaveBeenCalledWith(undefined, agent.id);
});

it('opens the remaining companion program without refreshing the main program catalog', async () => {
  calls.auths = [
    { status: { kind: 'authenticated' }, login: null },
    { status: { kind: 'unauthenticated' }, login: null },
  ];
  const { row, openSignIn } = await renderSignIn({ ...agent, programs: [program(agent.id, 'tui'), program('companion', 'acp')] }, { remote: null });
  expect(row?.status).toBe('partial');
  openSignIn();
  const modal = calls.show.mock.lastCall![0];
  expect(modal.steps).toEqual([{ methodId: 'companion-login', program: 'companion', transport: 'acp-authenticate' }]);
  modal.onClose?.();
  expect(calls.refresh).toHaveBeenCalledTimes(1);
  expect(calls.tag).toHaveBeenCalledWith('subscriptions', null, agent.id);
  expect(calls.models).not.toHaveBeenCalled();
  expect(calls.credentials).not.toHaveBeenCalled();
});
