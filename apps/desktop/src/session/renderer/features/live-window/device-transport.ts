import { SESSION_HOST_READY_EVENT } from '@shared/lib/ipc/session-host-device-frames';
import { unwrapPayload } from '@gugu/core/cloud/payload';
import { callDeviceRpc, subscribeDeviceRpcEvents } from '@/lib/deviceRpc';
import { rendererLogger } from '@/lib/log';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { PROJECTION_REMOTE_RPC, PROJECTION_REMOTE_PACKET, PROJECTION_REMOTE_PAGE_STATE, remoteProjectionInputOutcome, remoteWatchRefusal } from '@shared/extensions/projection-remote-rpc';
import { LIVE_WINDOW_SOURCES_CHANGED } from '@shared/extensions/live-window-protocol';
import type { LiveWindowTransport } from './transport';
import { liveWindowDescriptors, viewerOnly } from './transport';

const log = rendererLogger('live-window/device');

/** Phone and desktop use the same account-authenticated device connection and projection watch. */
export function deviceLiveWindowTransport(deviceId: string): LiveWindowTransport {
  const ask = async (type: string, payload: unknown) => {
    const response = await callDeviceRpc<Record<string, unknown>>(deviceId, type, payload, { timeoutMs: 30_000 });
    if (response.error) throw Object.assign(new Error(response.error.message), { code: response.error.code });
    return response.result ?? {};
  };
  return {
    list: async sessionId => liveWindowDescriptors((await ask(PROJECTION_REMOTE_RPC.sources, { session: sessionId })).sources, sessionId),
    async observe(sessionId, changed) {
      const watch = crypto.randomUUID();
      let closed = false;
      const join = () => ask(PROJECTION_REMOTE_RPC.observeSources, { watch, session: sessionId });
      const rejoin = () => {
        if (!closed) void join().then(() => { if (!closed) changed(); }, (error: unknown) => log.warn({ error }, 'Could not rejoin live picture source metadata'));
      };
      const off = subscribeDeviceRpcEvents(deviceId, payload => {
        const event = unwrapPayload(payload) as { type?: unknown; watch?: unknown; session?: unknown };
        // That computer started again: it holds no observation from before, and its pictures are new ones.
        if (event.type === SESSION_HOST_READY_EVENT) rejoin();
        else if (!closed && event.type === LIVE_WINDOW_SOURCES_CHANGED && event.watch === watch && event.session === sessionId) changed();
      }, {
        onChannelSwitching: () => ({ type: PROJECTION_REMOTE_RPC.unobserveSources, payload: { watch } }),
        onChannelResubscribed: () => rejoin(),
      });
      try { await join(); }
      catch (error) { closed = true; off(); throw error; }
      return () => { closed = true; off(); void ask(PROJECTION_REMOTE_RPC.unobserveSources, { watch }).catch((error: unknown) => log.warn({ error }, 'Could not release live picture metadata watch')); };
    },
    picture(source, page) {
      let watch: string | null = null, generation = '', switching = false;
      const body = source.type === 'task-page' ? { session: source.sessionId, page: true as const }
        : { session: source.sessionId, app: source.appId, version: source.appVersion, source: source.id };
      const join = (watchId: string, presentation?: 1) => ask(PROJECTION_REMOTE_RPC.watch, { watch: watchId, ...body, video: 1, ...(presentation ? { presentation } : {}) })
        .catch((error: Error & { code?: string }) => { throw remoteWatchRefusal(error, document.documentElement.lang || navigator.language); });
      let presentation: 1 | undefined;
      return {
        projection: {
          ...viewerOnly,
          watch: async args => { watch = args.watchId; presentation = args.presentation; await join(args.watchId, presentation); },
          unwatch: async ({ watchId }) => { if (watch === watchId) watch = null; await ask(PROJECTION_REMOTE_RPC.unwatch, { watch: watchId }); },
          send: async ({ watchId, packet }) => {
            const { outcome, failure } = remoteProjectionInputOutcome(await ask(PROJECTION_REMOTE_RPC.send, { watch: watchId, packet }));
            if (failure) log.warn({ failure, status: outcome.status }, 'The watched computer did not apply live picture input');
            return outcome;
          },
        },
        onProjection: handler => subscribeDeviceRpcEvents(deviceId, payload => {
          const event = unwrapPayload(payload) as { type?: unknown; watch?: unknown; packet?: ProjectionHostPacket; state?: Parameters<typeof page>[0] };
          if (!watch || event.watch !== watch) return;
          if (event.type === PROJECTION_REMOTE_PACKET && event.packet) { generation = event.packet.generation; handler(watch, event.packet); }
          if (event.type === PROJECTION_REMOTE_PAGE_STATE && event.state) page(event.state);
        }, {
          onChannelSwitching: () => { switching = true; return watch ? { type: PROJECTION_REMOTE_RPC.unwatch, payload: { watch } } : undefined; },
          onChannelResubscribed: rejoin => {
            if ((!rejoin && !switching) || !watch) return;
            switching = false; const current = watch;
            void join(current, presentation).catch((error: unknown) => {
              log.warn({ error }, 'Could not rejoin a live picture');
              if (watch === current) handler(current, { type: 'state', generation, state: 'closed', reason: 'The live picture connection ended' });
            });
          },
        }),
      };
    },
  };
}
