import { APP_FRAME_MARKER, type FrameToHost, type HostToFrame } from '@shared/extensions/app-runtime-protocol';
import { createGugu } from './create-gugu';
import * as files from './files-entry';
import { messageHost } from './framed-host';
import { programCall } from './program-call';
import { setSyncPortSource, type SyncPortLike } from './sync-link';

/** A program's channel to main: the child's IPC (`process.send` / `process.on('message')`). */
export type ProgramChannel = {
  send?: (message: unknown) => boolean;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  channel?: { unref(): void };
};

function dispatchHostMessage(message: unknown, syncPort: SyncPortLike, handler: (message: unknown) => void): void {
  const frame = message as HostToFrame | null;
  if (frame?.m === APP_FRAME_MARKER) {
    if (frame.t === 'sync') return syncPort.onmessage?.({ data: frame.data });
    // Host-owned projection events run outside any active tool's agent authority.
    if (frame.t === 'event' && ['projectionSource', 'appSurface', 'taskPage'].includes(frame.event?.type ?? '')) {
      return programCall.exit(() => handler(message));
    }
  }
  handler(message);
}

/**
 * App MCP requests and file sync share the channel to main (F16).
 * Requests carry their live tool call identity, and program files publish no presence.
 */
export function startProgramGugu(channel: ProgramChannel): Readonly<Record<string, unknown>> {
  const send = channel.send?.bind(channel);
  if (!send) throw new Error('gugu: this program was not started by gugu (it has no host channel)');
  const syncPort: SyncPortLike = {
    postMessage: (data) => send({ m: APP_FRAME_MARKER, t: 'sync', data } satisfies FrameToHost),
    onmessage: null,
  };
  const host = messageHost(
    {
      post: (message) => {
        const callId = message.t === 'call' ? programCall.getStore() : undefined;
        send(callId === undefined ? message : { ...message, call: callId });
      },
      listen: (handler) => {
        channel.on('message', (message) => dispatchHostMessage(message, syncPort, handler));
        // Listening does not keep the program alive: it lives as long as its own work does (its MCP server reading stdin).
        // A program that failed and stopped working exits instead of hanging until gugu's initialize times out.
        channel.channel?.unref();
      },
    },
    { program: true },
  );
  setSyncPortSource(() => Promise.resolve(syncPort));
  return Object.freeze({ ...createGugu(host, { files: () => Promise.resolve(files) }),
    /** Custom MCP commands enter the host-stamped call just as tools modules do automatically. */
    withCall<T>(meta: Record<string, unknown> | undefined, work: () => T): T {
      const id = meta?.['gugu/call'];
      if (typeof id !== 'string' || !id || typeof work !== 'function') throw new Error('withCall needs the MCP request metadata and a callback');
      // Main still checks this random ID against this program's live call map on every verb.
      return programCall.run(id, work);
    },
  });
}
