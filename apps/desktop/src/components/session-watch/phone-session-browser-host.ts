import { rendererLogger } from '@/lib/log';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { unwrapPayload } from '@gugu/core/cloud/payload';
import { callDeviceRpc, subscribeDeviceRpcEvents } from '@/lib/deviceRpc';
import type { SessionAppPageControl, SessionAppPageControlResult, SessionAppPageState } from '@shared/browser-session-app-page';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { SESSION_HOST_READY_EVENT } from '@shared/lib/ipc/session-host-device-frames';
import { PROJECTION_REMOTE_RPC, PROJECTION_REMOTE_PACKET, PROJECTION_REMOTE_PAGE_STATE, remoteProjectionInputOutcome, remoteWatchRefusal } from '@shared/extensions/projection-remote-rpc';
import type { ProjectionHost } from '@/session/app-runtime/projection-source';

/** A person's phone watches the task's existing page through the same authenticated watch as another desktop. */
export function phoneSessionBrowserHost(deviceId: string, sessionId: string, page: (state: SessionAppPageState) => void) {
  let watch: string | null = null;
  let generation = '';
  let switching = false;
  const ask = async (type: string, payload: unknown) => {
    const response = await callDeviceRpc<Record<string, unknown>>(deviceId, type, payload, { timeoutMs: 30_000 });
    if (response.error) {
      rendererLogger('mobile/task-browser').warn({ error: response.error, method: type }, 'Task browser request failed');
      const refusal = type === PROJECTION_REMOTE_RPC.watch ? remoteWatchRefusal(response.error, document.documentElement.lang || navigator.language) : response.error;
      throw Object.assign(new Error(refusal === response.error ? translateSessionMessage('browser.sessionUnavailable') : (refusal as Error).message), { code: response.error.code });
    }
    return response.result ?? {};
  };
  /** The same watch asked again, when the connection or the computer watched was gone and is back. */
  const rejoin = (handler: (watchId: string, packet: ProjectionHostPacket) => void) => {
    const current = watch;
    if (!current) return;
    void ask(PROJECTION_REMOTE_RPC.watch, { watch: current, session: sessionId, page: true, video: 1 }).catch(error => {
      rendererLogger('mobile/task-browser').warn({ error }, 'Could not reconnect the task browser');
      if (watch === current) handler(current, { type: 'state', generation, state: 'closed', reason: translateSessionMessage('browser.sessionUnavailable') });
    });
  };
  const host: ProjectionHost = {
    projection: {
      watch: async ({ watchId }) => { watch = watchId; await ask(PROJECTION_REMOTE_RPC.watch, { watch: watchId, session: sessionId, page: true, video: 1 }); },
      unwatch: async ({ watchId }) => { if (watch === watchId) watch = null; await ask(PROJECTION_REMOTE_RPC.unwatch, { watch: watchId }); },
      send: async ({ watchId, packet }) => {
        const { outcome, failure } = remoteProjectionInputOutcome(await ask(PROJECTION_REMOTE_RPC.send, { watch: watchId, packet }));
        if (failure) rendererLogger('mobile/task-browser').warn({ failure, status: outcome.status }, 'The watched computer did not apply task page input');
        return outcome;
      },
      create: () => Promise.reject(new Error('The task page is watched here')),
      publish: () => Promise.reject(new Error('The task page is watched here')),
      close: async () => {}, closed: async () => {}, inputResult: async () => {},
    },
    onProjection: handler => subscribeDeviceRpcEvents(deviceId, payload => {
      const event = unwrapPayload(payload) as { type?: string; watch?: string; packet?: ProjectionHostPacket; state?: SessionAppPageState };
      // That computer started again: it holds no watch from before.
      if (event.type === SESSION_HOST_READY_EVENT) return rejoin(handler);
      if (!watch || event.watch !== watch) return;
      if (event.type === PROJECTION_REMOTE_PACKET && event.packet) { generation = event.packet.generation; handler(watch, event.packet); }
      if (event.type === PROJECTION_REMOTE_PAGE_STATE && event.state) page(event.state);
    }, {
      onChannelSwitching: () => { switching = true; return watch ? { type: PROJECTION_REMOTE_RPC.unwatch, payload: { watch } } : undefined; },
      onChannelResubscribed: again => {
        if ((!again && !switching) || !watch) return;
        switching = false;
        rejoin(handler);
      },
    }),
  };
  return { host, async control(control: SessionAppPageControl): Promise<SessionAppPageControlResult> {
    if (!watch) throw new Error('The browser page is not watched');
    return (await ask(PROJECTION_REMOTE_RPC.control, { watch, control })).inspection as SessionAppPageControlResult;
  } };
}
