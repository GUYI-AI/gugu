// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineCreateContext } from './use-machine-create-target';
import { useMachineCreateContext } from './use-machine-create-target';

type WorkspaceRead = { state: 'unknown' } | { state: 'value'; value: string; error: Error | null };
type Target = Parameters<typeof useMachineCreateContext>[0];

const mock = vi.hoisted(() => ({
  read: vi.fn<(replica: unknown, keys: readonly string[] | null, options: { read: boolean }) => WorkspaceRead>(),
  connection: vi.fn<(deviceId: string) => 'connected' | 'disconnected'>(),
  notice: vi.fn(),
}));

vi.mock('@/lib/replica', async (original) => ({
  ...await original<typeof import('@/lib/replica')>(),
  useReplica: mock.read,
}));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({
  remoteHostsStore: {
    device: () => ({ label: 'Build host' }),
    connectionState: mock.connection,
    dialsSinceOpen: () => 0,
    wakeFailure: () => null,
  },
}));
vi.mock('@renderer/features/remote-hosts/machine-notice', async (original) => ({
  ...await original<typeof import('@renderer/features/remote-hosts/machine-notice')>(),
  useMachineNotice: mock.notice,
}));
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string, values?: { device?: string }) => values?.device ? `${key} (${values.device})` : key }),
}));

let root: Root;
let host: HTMLDivElement;
let context: MachineCreateContext | null;

function Probe({ target }: { target: Target }) {
  context = useMachineCreateContext(target);
  return null;
}

async function choose(target: Target) {
  await act(async () => root.render(<Probe target={target} />));
  return context;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mock.read.mockReturnValue({ state: 'unknown' });
  mock.connection.mockReturnValue('connected');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('machine creation context', () => {
  it('waits for a connected machine’s workspace only when there is no fixed project', async () => {
    expect(await choose(null)).toBeNull();
    expect(mock.read).toHaveBeenLastCalledWith(expect.anything(), null, { read: false });

    expect(await choose({ deviceId: 'build' })).toMatchObject({
      projectId: undefined, isContextPending: true, blocked: false, machine: { label: 'Build host' },
    });
    expect(mock.read).toHaveBeenLastCalledWith(expect.anything(), ['build'], { read: true });

    expect(await choose({ deviceId: 'build', projectId: 'chosen-project' })).toMatchObject({
      projectId: 'chosen-project', isContextPending: false, blockReason: null,
      host: { remote: { deviceId: 'build', online: true } },
    });
    expect(mock.read).toHaveBeenLastCalledWith(expect.anything(), null, { read: true });
  });

  it('retains the workspace while disconnected and suppresses the machine notice', async () => {
    mock.connection.mockReturnValue('disconnected');
    mock.read.mockReturnValue({ state: 'value', value: 'retained-project', error: null });

    expect(await choose({ deviceId: 'build' })).toMatchObject({
      projectId: 'retained-project', isContextPending: false, blockReason: null, blocked: true,
      host: { remote: { deviceId: 'build', online: false } },
    });
    expect(mock.read).toHaveBeenLastCalledWith(expect.anything(), ['build'], { read: false });
    expect(mock.notice).toHaveBeenLastCalledWith(null, 'Build host', null, expect.any(Function));
  });

  it('does not dispatch to a retained workspace when its latest read failed', async () => {
    mock.read.mockReturnValue({ state: 'value', value: 'old-project', error: new Error('connection lost') });

    expect(await choose({ deviceId: 'build' })).toMatchObject({
      projectId: undefined, isContextPending: false, blocked: false,
      blockReason: 'deviceScope.unreachable (Build host)',
    });
  });
});
