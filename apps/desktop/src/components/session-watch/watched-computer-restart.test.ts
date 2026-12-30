import { describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({
  asked: [] as { type: string; payload: Record<string, unknown> }[],
  heard: [] as ((payload: unknown) => void)[],
}));
vi.mock('@/lib/deviceRpc', () => ({
  callDeviceRpc: async (_device: string, type: string, payload: Record<string, unknown>) => { rpc.asked.push({ type, payload }); return { result: {} }; },
  subscribeDeviceRpcEvents: (_device: string, listener: (payload: unknown) => void) => { rpc.heard.push(listener); return () => {}; },
}));
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ warn: () => {} }) }));
vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }));

import { deviceLiveWindowTransport } from '@/session/renderer/features/live-window/device-transport';
import { phoneSessionBrowserHost } from './phone-session-browser-host';

/** What the computer watched says once it has started again: it holds no watch from before. */
const started = async () => {
  for (const listener of rpc.heard) listener({ type: 'broadcast', event: 'broadcast', payload: { type: 'taskhost.ready' } });
  await new Promise(resolve => setTimeout(resolve, 0));
};

describe('a watched computer that started again', () => {
  it("is asked again for the phone's browser watch", async () => {
    rpc.asked.length = 0; rpc.heard.length = 0;
    const { host } = phoneSessionBrowserHost('device', 'task', () => {});
    host.onProjection!(() => {});
    await started();
    // Nothing was watched yet: there is nothing to ask for.
    expect(rpc.asked).toEqual([]);
    await host.projection!.watch({ id: 'page', watchId: 'watch-1', presentation: 1 });
    await started();
    expect(rpc.asked).toEqual([rpc.asked[0], rpc.asked[0]]);
    await host.projection!.unwatch({ watchId: 'watch-1' });
    rpc.asked.length = 0;
    await started();
    expect(rpc.asked).toEqual([]);
  });

  it('is asked again what pictures the live window has to show', async () => {
    rpc.asked.length = 0; rpc.heard.length = 0;
    const changed = vi.fn();
    const stop = await deviceLiveWindowTransport('device').observe('task', changed);
    await started();
    expect(rpc.asked.map(ask => ask.type)).toEqual(['appProjection.observeSources', 'appProjection.observeSources']);
    expect(rpc.asked[1]).toEqual(rpc.asked[0]);
    expect(changed).toHaveBeenCalledOnce();
    stop();
    rpc.asked.length = 0;
    await started();
    expect(rpc.asked).toEqual([]);
  });
});
