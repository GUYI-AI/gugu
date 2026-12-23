// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { installRemoteHostsBridge, type RemoteHostDevice } from '@shared/remote-hosts';
import { decodeHostWsMessage, encodeHostWsMessage } from '@shared/lib/ipc/host-ws-protocol';
import { RemoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { closeMachineClient, machineLinkState, machineWireTransport } from '@renderer/lib/machine-clients';

it('a wire retry while B is signed in does not keep A on the removed bridge', async () => {
  const row: RemoteHostDevice = {
    id: 'fixture-host', label: 'Lab', isOnline: true, directTerminal: true, viaTunnel: true,
    lastSeenAt: null, platform: 'linux', sessionDigest: null,
  };
  const opened: string[] = [];
  function attach(owner: string, devices: RemoteHostDevice[]) {
    const observers = new Set<() => void>();
    const remove = installRemoteHostsBridge({
      listDevices: () => devices,
      subscribeDevices: fn => { observers.add(fn); return () => observers.delete(fn); },
      pickFolder: async () => null,
      openSessionHost: () => async ({ onFrame }) => {
        opened.push(owner);
        return {
          close() {},
          send(frame) {
            const request = decodeHostWsMessage(frame);
            if (request?.t !== 'invoke' || request.channel !== 'acp-wire:connect') return;
            onFrame(encodeHostWsMessage({ t: 'port', channel: 'acp-wire:port', port: 1 }));
            onFrame(encodeHostWsMessage({ t: 'result', id: request.id, ok: true, value: null }));
          },
        };
      },
    });
    return { remove, observers };
  }
  const { appState } = await import('@renderer/lib/stores/app-state');
  const revalidate = vi.spyOn(appState.navigation, 'revalidate').mockImplementation(() => {});
  const store = new RemoteHostsStore();
  store.start();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const first = attach('A', [row]);
  const wire = machineWireTransport(row.id, 'acp-wire');
  let last: ReturnType<typeof attach> | undefined;
  try {
    await vi.advanceTimersByTimeAsync(10);
    expect(opened).toEqual(['A']);
    first.remove();
    const other = attach('B', []);
    await vi.advanceTimersByTimeAsync(150);
    other.remove();
    last = attach('A2', [row]);
    await vi.advanceTimersByTimeAsync(1000);
    expect.soft(opened).toEqual(['A', 'A2']);
    expect.soft(machineLinkState(row.id)).toBe('open');
    expect.soft(other.observers.size).toBe(0);
  } finally {
    wire.close?.();
    last?.remove();
    first.remove();
    closeMachineClient(row.id);
    revalidate.mockRestore();
    vi.useRealTimers();
  }
});
