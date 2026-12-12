import { rendererLogger } from '@/lib/log';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { unwrapPayload } from '@gugu/core/cloud/payload';
import { callDeviceRpc, subscribeDeviceRpcEvents } from '@/lib/deviceRpc';
import type { SessionAppPageControl, SessionAppPageControlResult, SessionAppPageState } from '@shared/browser-session-app-page';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { PROJECTION_REMOTE_RPC, PROJECTION_REMOTE_PACKET, PROJECTION_REMOTE_PAGE_STATE, remoteProjectionInputOutcome } from '@shared/extensions/projection-remote-rpc';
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
      throw Object.assign(new Error(translateSessionMessage('browser.sessionUnavailable')), { code: response.error.code });
    }
    return response.result ?? {};
  };
  const host: ProjectionHost = {
    projection: {
      watch: async ({ watchId }) => { watch = watchId; await ask(PROJECTION_REMOTE_RPC.watch, { watch: watchId, session: sessionId, page: true }); },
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
      if (!watch || event.watch !== watch) return;
      if (event.type === PROJECTION_REMOTE_PACKET && event.packet) { generation = event.packet.generation; handler(watch, event.packet); }
      if (event.type === PROJECTION_REMOTE_PAGE_STATE && event.state) page(event.state);
    }, {
      onChannelSwitching: () => { switching = true; return watch ? { type: PROJECTION_REMOTE_RPC.unwatch, payload: { watch } } : undefined; },
      onChannelResubscribed: rejoin => {
        if ((!rejoin && !switching) || !watch) return;
        switching = false; const current = watch;
        void ask(PROJECTION_REMOTE_RPC.watch, { watch: current, session: sessionId, page: true }).catch(error => {
          rendererLogger('mobile/task-browser').warn({ error }, 'Could not reconnect the task browser');
          if (watch === current) handler(current, { type: 'state', generation, state: 'closed', reason: translateSessionMessage('browser.sessionUnavailable') });
        });
      },
    }),
  };
  return { host, async control(control: SessionAppPageControl): Promise<SessionAppPageControlResult> {
    if (!watch) throw new Error('The browser page is not watched');
    return (await ask(PROJECTION_REMOTE_RPC.control, { watch, control })).inspection as SessionAppPageControlResult;
  } };
}
