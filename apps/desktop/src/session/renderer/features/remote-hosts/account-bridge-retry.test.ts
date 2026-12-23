// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { installRemoteHostsBridge, type RemoteHostDevice } from '@shared/remote-hosts';
import { decodeHostWsMessage, encodeHostWsMessage } from '@shared/lib/ipc/host-ws-protocol';
import { RemoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { getAcpRuntimeClient } from '@renderer/lib/acp/runtime-client';
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client';
import { closeMachineClient, machineLinkState } from '@renderer/lib/machine-clients';

it('a wire retry while B is signed in does not keep A on the removed bridge', async () => {
  const row: RemoteHostDevice = {
    id: 'fixture-host', label: 'Lab', isOnline: true, directTerminal: true, viaTunnel: true,
    lastSeenAt: null, platform: 'linux', sessionDigest: null,
  };
  const opened: string[] = [];
  const channels: string[] = [];
  function attach(owner: string, devices: RemoteHostDevice[]) {
    const observers = new Set<() => void>();
    const factories: string[] = [];
    const remove = installRemoteHostsBridge({
      listDevices: () => devices,
      subscribeDevices: fn => { observers.add(fn); return () => observers.delete(fn); },
      pickFolder: async () => null,
      openSessionHost: (deviceId) => {
        factories.push(deviceId);
        return async ({ onFrame }) => {
          opened.push(owner);
          return {
            close() {},
            send(frame) {
              const request = decodeHostWsMessage(frame);
              if (request?.t !== 'invoke' || !request.channel.endsWith(':connect')) return;
              const channel = request.channel.slice(0, -':connect'.length);
              channels.push(owner + '/' + channel);
              // Leave the first configuration request waiting for its port when we switch.
              if (owner === 'A' && channel === 'agent-config-wire') return;
              onFrame(encodeHostWsMessage({ t: 'port', channel: channel + ':port', port: channels.length }));
              onFrame(encodeHostWsMessage({ t: 'result', id: request.id, ok: true, value: null }));
            },
          };
        };
      },
    });
    return { remove, observers, factories };
  }
  const { appState } = await import('@renderer/lib/stores/app-state');
  const revalidate = vi.spyOn(appState.navigation, 'revalidate').mockImplementation(() => {});
  const store = new RemoteHostsStore();
  store.start();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const first = attach('A', [row]);
  const acp = await getAcpRuntimeClient(row.id);
  const config = await getAgentConfigRuntimeClient(row.id);
  const rejected = vi.fn();
  void config.listCustomModels().catch(rejected);
  void acp.connection.snapshot('machine-status').catch(rejected);
  let last: ReturnType<typeof attach> | undefined;
  try {
    await vi.advanceTimersByTimeAsync(10);
    expect(opened).toEqual(['A']);
    expect(await getAcpRuntimeClient(row.id)).toBe(acp);
    expect(rejected).not.toHaveBeenCalled();
    first.remove();
    const other = attach('B', []);
    const subscriptions = other.observers.size;
    await vi.advanceTimersByTimeAsync(150);
    expect.soft(other.factories).toEqual([]);
    expect.soft(other.observers.size).toBe(subscriptions);
    expect.soft(rejected).toHaveBeenCalledTimes(2);
    expect.soft(acp.connection.connected).toBe(false);
    const waiting = vi.fn();
    void acp.connection.whenConnected(new AbortController().signal).catch(waiting);
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting).toHaveBeenCalledWith(expect.objectContaining({ code: 'DISCONNECTED' }));
    other.remove();
    last = attach('A2', [row]);
    await vi.advanceTimersByTimeAsync(250);
    expect.soft(channels.filter(name => name.startsWith('A2/'))).toEqual([]);
    expect(await getAcpRuntimeClient(row.id)).not.toBe(acp);
    expect(await getAgentConfigRuntimeClient(row.id)).not.toBe(config);
    await vi.advanceTimersByTimeAsync(1000);
    expect.soft(opened).toEqual(['A', 'A2']);
    expect.soft(channels.filter(name => name.startsWith('A2/')).sort()).toEqual(['A2/acp-wire', 'A2/agent-config-wire']);
    expect.soft(machineLinkState(row.id)).toBe('open');
    expect.soft(other.observers.size).toBe(0);
  } finally {
    last?.remove();
    first.remove();
    closeMachineClient(row.id);
    revalidate.mockRestore();
    vi.useRealTimers();
  }
});
