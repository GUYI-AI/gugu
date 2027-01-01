import { randomUUID } from 'node:crypto';
import type { DeviceRpcHandlerContext, DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder';
import { LIVE_WINDOW_SOURCES_CHANGED, type LiveWindowResourceDescriptor } from '@shared/extensions/live-window-protocol';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { readSessionAppPageControl, type SessionAppPageControl, type SessionAppPageControlResult, type SessionAppPageState } from '@shared/browser-session-app-page';
import { log } from '@main/lib/logger';

/**
 * #1607 node 5 — an App's projection, watched from another of the person's computers.
 *
 * The App's page is on the computer the person looks at; its program and the projection it publishes are on the machine
 * the session is on ("页面跟着人，程序跟着数据"). The person's computer asks this machine over the device connection both
 * already share (Gugu cloud or SSH; the trust boundary is the account, as for `agentSession.app_call`): watch a projection,
 * send it the viewer's packets (frame acknowledgements and input), stop watching. Pictures come back as events to that
 * asker only, as video (picture-encoder-page.ts). The projection's own one-picture-in-flight acknowledgement paces them: a
 * slow link lowers the frame rate, it never builds a backlog. Nothing here knows what the picture shows or how the App made it.
 */
import { PROJECTION_REMOTE_RPC, PROJECTION_REMOTE_PACKET, PROJECTION_REMOTE_PAGE_STATE } from '@shared/extensions/projection-remote-rpc';
/** Viewers held for other computers at once (each is one page watching one projection). */
export const PROJECTION_REMOTE_VIEWERS = 32;

/** An App's projection in a session there, or (`page: true`) that task's own browser page, which is gugu's. */
export type ProjectionRemoteAppWatch = { app: string; version: string; session: string; source: string; presentation?: 1 };
export type ProjectionRemotePacketEvent = { type: typeof PROJECTION_REMOTE_PACKET; watch: string; packet: ProjectionHostPacket };
export type ProjectionRemotePageStateEvent = { type: typeof PROJECTION_REMOTE_PAGE_STATE; watch: string; state: SessionAppPageState };

type Viewer = { receive(packet: unknown): Promise<void>; control?(control: SessionAppPageControl): Promise<SessionAppPageControlResult>; close(reason?: string): void };
export interface ProjectionRemoteSources {
  list?(sessionId: string): Promise<LiveWindowResourceDescriptor[]>;
  observe?(sessionId: string, changed: () => void): () => void;
  /** Admit a viewer for this App's projection in this session, on this machine; throws a coded refusal. */
  connect(input: ProjectionRemoteAppWatch, send: (packet: ProjectionHostPacket) => void): Promise<Viewer>;
  /** The task's own browser page on this machine, with its toolbar's state. */
  page(session: string, send: (packet: ProjectionHostPacket) => void, state: (state: SessionAppPageState) => void, presentation?: boolean): Promise<Viewer>;
}

/**
 * Realtime's `max_payload_size_in_kb` (3000 on the production tenant, `_realtime.tenants`): a larger broadcast is accepted
 * (`send` answers ok) and never delivered, so the watcher would wait for that picture forever. Realtime measures the whole
 * message, envelope included, and whether its kB is 1000 or 1024 bytes is not documented: count 1000, less 64 KB for the
 * envelope. Base64 is ASCII, so the frame's data length is its size there.
 */
export const REALTIME_FRAME_CHARS = 3000 * 1000 - 64 * 1024;
const UPDATE_THE_VIEWER = 'Update Gugu on this device to watch. 请把这台设备上的咕咕更新到最新版。';
const ID = /^[A-Za-z0-9_-]{8,128}$/;
const text = (value: unknown, max = 256): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const refuse = (code: string, message: string) => ({ error: { code, message } });

export function createProjectionRemoteHost(sources: ProjectionRemoteSources) {
  const sourceWatches = new Map<string, () => void>();
  const viewers = new Map<string, { viewer: Viewer; stop(): void }>();
  const end = (watch: string, reason?: string) => {
    const entry = viewers.get(watch);
    if (!entry) return;
    viewers.delete(watch);
    entry.stop();
    entry.viewer.close(reason);
  };

  const handlers: DeviceRpcHandlers = {
    [PROJECTION_REMOTE_RPC.sources]: async (payload) => {
      const body = (payload ?? {}) as { session?: unknown };
      if (Object.keys(body).some(key => key !== 'session') || !text(body.session)) return refuse('invalid_payload', 'A session is required');
      const list = sources.list;
      if (!list) return refuse('unavailable', 'This host cannot describe live picture sources');
      try { return { result: { sources: await list(body.session) } }; }
      catch (error) { return refuse('refused', error instanceof Error ? error.message : String(error)); }
    },
    [PROJECTION_REMOTE_RPC.observeSources]: async (payload, ctx) => {
      const body = (payload ?? {}) as { watch?: unknown; session?: unknown };
      if (Object.keys(body).some(key => !['watch', 'session'].includes(key)) || !text(body.watch) || !ID.test(body.watch) || !text(body.session)) {
        return refuse('invalid_payload', 'A watch and session are required');
      }
      const { list, observe } = sources;
      if (!list) return refuse('unavailable', 'This host cannot describe live picture sources');
      try { await list(body.session); } catch (error) { return refuse('refused', error instanceof Error ? error.message : String(error)); }
      if (!observe) return refuse('unavailable', 'This host cannot observe live picture sources');
      sourceWatches.get(body.watch)?.();
      if (sourceWatches.size >= PROJECTION_REMOTE_VIEWERS) return refuse('busy', 'Too many source lists are observed');
      const watch = body.watch, session = body.session;
      let offDetached = () => {};
      const off = observe(session, () => {
        void Promise.resolve(ctx.publishEvent({ type: LIVE_WINDOW_SOURCES_CHANGED, watch, session })).catch(() => {
          sourceWatches.get(watch)?.(); sourceWatches.delete(watch);
        });
      });
      const stop = () => { off(); offDetached(); sourceWatches.delete(watch); };
      sourceWatches.set(watch, stop);
      offDetached = ctx.asker?.onDetached(stop) ?? (() => {});
      return { result: { observing: true } };
    },
    [PROJECTION_REMOTE_RPC.unobserveSources]: payload => {
      const watch = (payload as { watch?: unknown } | null)?.watch;
      if (!text(watch)) return refuse('invalid_payload', 'A watch is required');
      sourceWatches.get(watch)?.();
      return { result: { closed: true } };
    },

    [PROJECTION_REMOTE_RPC.watch]: async (payload, ctx: DeviceRpcHandlerContext) => {
      const body = (payload ?? {}) as Partial<Record<'watch' | 'session' | 'page' | 'video' | keyof ProjectionRemoteAppWatch, unknown>>;
      const page = body.page === true;
      const keys = page ? ['watch', 'session', 'page', 'presentation', 'video'] : ['watch', 'app', 'version', 'session', 'source', 'presentation', 'video'];
      if (Object.keys(body).some(key => !keys.includes(key)) || body.presentation !== undefined && body.presentation !== 1 || body.video !== undefined && body.video !== 1
        || !text(body.watch) || !ID.test(body.watch) || !text(body.session)
        || !page && (!text(body.app) || !text(body.version, 64) || !text(body.source))) {
        return refuse('invalid_payload', 'watch and session are required, with page, or with app, version and source');
      }
      const watch = body.watch;
      const session = body.session;
      end(watch);
      // A Gugu from before pictures were video: told what to do in the one place it shows, the end of its watch.
      if (body.video !== 1) {
        const generation = randomUUID();
        for (const packet of [{ type: 'state', generation, state: 'connecting' },
          { type: 'state', generation, state: 'closed', reason: UPDATE_THE_VIEWER }] as const) {
          void Promise.resolve(ctx.publishEvent({ type: PROJECTION_REMOTE_PACKET, watch, packet } satisfies ProjectionRemotePacketEvent))
            .catch((error: unknown) => log.warn('[projection-remote] push failed', { error: String(error) }));
        }
        return { result: { watching: true } };
      }
      if (viewers.size >= PROJECTION_REMOTE_VIEWERS) return refuse('busy', 'Too many projections are watched from other computers');
      let viewer: Viewer;
      try {
        const send = (packet: ProjectionHostPacket) => {
          const event = { type: PROJECTION_REMOTE_PACKET, watch, packet } satisfies ProjectionRemotePacketEvent;
          if (packet.type === 'frame' && packet.frame.data.length > REALTIME_FRAME_CHARS) {
            log.warn('[projection-remote] frame over the broadcast limit', { chars: packet.frame.data.length });
            end(watch, `This picture (${Math.round(packet.frame.data.length / 1024)} KB) is too large to show on another device`);
            return;
          }
          // A picture that cannot be pushed ends this viewer; the page reconnects instead of waiting for an ACK that never comes.
          void Promise.resolve(ctx.publishEvent(event))
            .catch((error: unknown) => { log.warn('[projection-remote] push failed', { error: String(error) }); end(watch); });
          // A task page's watch goes on: it hears again when the task has a page (@@@follows-the-task).
          if (!page && packet.type === 'state' && packet.state === 'closed') {
            const entry = viewers.get(watch);
            if (entry?.viewer === viewer) { viewers.delete(watch); entry.stop(); }
          }
        };
        const state = (state: SessionAppPageState) => {
          void Promise.resolve(ctx.publishEvent({ type: PROJECTION_REMOTE_PAGE_STATE, watch, state } satisfies ProjectionRemotePageStateEvent))
            .catch((error: unknown) => log.warn('[projection-remote] page state push failed', { error: String(error) }));
        };
        viewer = page ? await sources.page(session, send, state, body.presentation === 1)
          : await sources.connect({ app: body.app as string, version: body.version as string, session, source: body.source as string,
            ...(body.presentation === 1 ? { presentation: 1 } : {}) }, send);
      } catch (error) {
        const code = typeof (error as { code?: unknown } | null)?.code === 'string' ? (error as { code: string }).code : 'refused';
        return refuse(code, error instanceof Error ? error.message : String(error));
      }
      // The asker's connection went away: nobody is left to acknowledge or drive.
      const stop = ctx.asker?.onDetached(() => end(watch)) ?? (() => {});
      viewers.set(watch, { viewer, stop });
      return { result: { watching: true } };
    },
    [PROJECTION_REMOTE_RPC.send]: async (payload) => {
      const body = (payload ?? {}) as { watch?: unknown; packet?: unknown };
      if (Object.keys(body).some(key => !['watch', 'packet'].includes(key)) || !text(body.watch)) return refuse('invalid_payload', 'watch and packet are required');
      const entry = viewers.get(body.watch);
      if (!entry) return refuse('not_open', 'This projection is not watched');
      try {
        await entry.viewer.receive(body.packet);
        return { result: { status: 'applied' } };
      } catch (error) {
        // The bridge on the asking computer turns this into the page's applied / rejected / unknown, as it does locally.
        const failure = error as { uncertain?: unknown; outcome?: unknown };
        return { result: { status: 'failed', message: error instanceof Error ? error.message : String(error),
          uncertain: failure?.uncertain === true, ...(failure?.outcome ? { outcome: failure.outcome } : {}) } };
      }
    },
    [PROJECTION_REMOTE_RPC.control]: async (payload) => {
      const body = (payload ?? {}) as { watch?: unknown; control?: unknown };
      const control = readSessionAppPageControl(body.control);
      if (Object.keys(body).some(key => !['watch', 'control'].includes(key)) || !text(body.watch) || !control) {
        return refuse('invalid_payload', 'watch and a page control are required');
      }
      const entry = viewers.get(body.watch);
      if (!entry?.viewer.control) return refuse('not_open', 'This page is not watched');
      try {
        const inspection = await entry.viewer.control(control);
        return { result: { done: true, ...(inspection ? { inspection } : {}) } };
      } catch (error) {
        return refuse('failed', error instanceof Error ? error.message : String(error));
      }
    },
    [PROJECTION_REMOTE_RPC.unwatch]: (payload) => {
      const watch = (payload as { watch?: unknown } | null)?.watch;
      if (!text(watch)) return refuse('invalid_payload', 'watch is required');
      end(watch);
      return { result: { closed: true } };
    },
  };

  return {
    handlers,
    dispose: () => { for (const stop of [...sourceWatches.values()]) stop(); for (const watch of [...viewers.keys()]) end(watch); },
    /** Test hook. */
    size: () => viewers.size,
  };
}
