import { randomUUID } from 'node:crypto';
import type { DeviceRpcResponse } from '@gugu/core/cloud/deviceRpcProtocol';
import { unwrapPayload } from '@gugu/core/cloud/payload';
import type { ProjectionHostPacket, ProjectionInputOutcome } from '@shared/extensions/projection-protocol';
import { ProjectionInputFailure } from './projection-input';
import type { SessionAppPageControl, SessionAppPageControlResult, SessionAppPageState } from '@shared/browser-session-app-page';
import type { ProjectionRemotePacketEvent, ProjectionRemotePageStateEvent } from './projection-remote-host';
import { PROJECTION_REMOTE_PACKET, PROJECTION_REMOTE_PAGE_STATE, PROJECTION_REMOTE_RPC } from '@shared/extensions/projection-remote-rpc';
import { SESSION_HOST_READY_EVENT } from '@shared/lib/ipc/session-host-device-frames';
import { log } from '@main/lib/logger';

/** #1607 node 5. A page watches on its session's machine over the device link, using the local projection packet format. */
export type ProjectionRemoteCaller = {
  call(deviceId: string, type: string, payload: unknown, options: { timeoutMs: number }): Promise<DeviceRpcResponse<unknown>>;
};
let caller: ProjectionRemoteCaller | null = null;
/** Installed by the main process with its cross-machine requester; its events come back through `projectionRemoteEvent`. */
export function setProjectionRemoteCaller(next: ProjectionRemoteCaller | null): void { caller = next; }

const watches = new Map<string, { deviceId: string; deliver(packet: ProjectionHostPacket): void; state?(state: SessionAppPageState): void;
  /** Asks that computer for the watch again. */
  again?(): void }>();

/**
 * A push from another machine, as the device requester hands it over: still in its broadcast envelope (`{ type: 'broadcast',
 * event, payload }`, over Gugu cloud and over SSH alike). False when it is not a projection's.
 */
export function projectionRemoteEvent(deviceId: string, payload: unknown): boolean {
  const event = unwrapPayload(payload) as Partial<Omit<ProjectionRemotePacketEvent, 'type'> & Omit<ProjectionRemotePageStateEvent, 'type'>> & { type?: unknown };
  // That computer started again: it holds no watch from before. Not taken: others wait to hear this too.
  if (event.type === SESSION_HOST_READY_EVENT) {
    for (const watch of watches.values()) if (watch.deviceId === deviceId) watch.again?.();
    return false;
  }
  if ((event.type !== PROJECTION_REMOTE_PACKET && event.type !== PROJECTION_REMOTE_PAGE_STATE) || typeof event.watch !== 'string') return false;
  const watch = watches.get(event.watch);
  // Only the machine that was asked may speak for a watch.
  if (watch?.deviceId !== deviceId) return true;
  if (event.type === PROJECTION_REMOTE_PACKET) {
    if (event.packet && typeof event.packet === 'object') watch.deliver(event.packet);
  } else if (event.state && typeof event.state === 'object') {
    watch.state?.(event.state);
  }
  return true;
}

const coded = (code: string, message: string) => Object.assign(new Error(message), { code });

async function ask(deviceId: string, type: string, payload: unknown, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!caller) throw coded('unavailable', 'This computer cannot reach your other computers yet');
  const reply = await caller.call(deviceId, type, payload, { timeoutMs });
  if (reply.error) throw coded(reply.error.code, reply.error.message);
  return (reply.result ?? {}) as Record<string, unknown>;
}

export async function watchRemoteProjection(
  deviceId: string,
  /** An App's projection in that session, or `{ session, page: true }`: that task's own browser page. */
  input: ({ app: string; version: string; session: string; source: string } | { session: string; page: true }) & { presentation?: 1 },
  deliver: (packet: ProjectionHostPacket) => void,
  /** A task page's toolbar state, as it changes there. */
  state?: (state: SessionAppPageState) => void,
): Promise<{ receive(packet: unknown): Promise<void>; control(control: SessionAppPageControl): Promise<SessionAppPageControlResult>; close(): void }> {
  const watch = randomUUID();
  let closed = false;
  // Registered before asking: the first picture can arrive before the answer.
  watches.set(watch, { deviceId, deliver: (packet) => { if (!closed) deliver(packet); }, state: (next) => { if (!closed) state?.(next); } });
  try {
    try { await ask(deviceId, PROJECTION_REMOTE_RPC.watch, { watch, ...input }, 30_000); }
    catch (error) {
      // API54 hosts reject the unknown opt-in before opening a watch. Keep their original pixel contract.
      if (input.presentation !== 1 || (error as { code?: string }).code !== 'invalid_payload') throw error;
      const { presentation: _presentation, ...legacy } = input;
      await ask(deviceId, PROJECTION_REMOTE_RPC.watch, { watch, ...legacy }, 30_000);
    }
  } catch (error) {
    watches.delete(watch);
    throw error;
  }
  // A task page is watched by its task, which that computer still knows; an App's projection there is gone for good.
  if ('page' in input) watches.get(watch)!.again = () => {
    void ask(deviceId, PROJECTION_REMOTE_RPC.watch, { watch, ...input }, 30_000)
      .catch((error: unknown) => log.warn('A task page watch was not taken up again', { error: String(error) }));
  };
  return {
    async receive(packet) {
      if (closed) throw new Error('Projection viewer is closed');
      const result = await ask(deviceId, PROJECTION_REMOTE_RPC.send, { watch, packet }, 60_000);
      if (result.status === 'applied') return;
      const message = typeof result.message === 'string' ? result.message.slice(0, 1000) : 'Projection input failed';
      throw new ProjectionInputFailure(message, result.uncertain === true, result.outcome as ProjectionInputOutcome | undefined);
    },
    async control(control) {
      if (closed) throw new Error('Projection viewer is closed');
      const result = await ask(deviceId, PROJECTION_REMOTE_RPC.control, { watch, control }, 30_000);
      return result.inspection as SessionAppPageControlResult;
    },
    close() {
      if (closed) return;
      closed = true;
      watches.delete(watch);
      void ask(deviceId, PROJECTION_REMOTE_RPC.unwatch, { watch }, 10_000).catch(() => undefined);
    },
  };
}
