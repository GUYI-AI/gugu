import { describe, expect, it, vi } from 'vitest';
import type { DeviceRpcHandlerContext } from '@gugu/core/cloud/deviceRpcResponder';
import { REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth';
import { SESSION_HOST_RPC, toPieces } from '@shared/lib/ipc/session-host-device-frames';
import { encodeHostWsMessage } from '@shared/lib/ipc/host-ws-protocol';
import { createSessionHostDeviceRpcHandlers } from './device-session-host';
import { FrameSessionHost } from './frame-host';

const client = 'fixture-client';
const echoChannel = 'sessionTimeline.sessionOlder';

function requestContext(): DeviceRpcHandlerContext {
  return {
    request: { type: 'fixture', request_id: 'fixture-id', user_id: 'fixture-owner', payload: null },
    env: {},
    publishEvent: vi.fn(),
  };
}

function requestWithDetachment(id: string) {
  const unsubscribe = vi.fn();
  let onDetached: (() => void) | undefined;
  const context: DeviceRpcHandlerContext = {
    ...requestContext(),
    asker: {
      id,
      onDetached(callback) {
        onDetached = callback;
        return unsubscribe;
      },
    },
  };
  return { context, detach: () => onDetached?.(), unsubscribe };
}

function frame(seq: number) {
  const message = encodeHostWsMessage({ t: 'invoke', id: seq + 1, channel: echoChannel, args: [seq] });
  return { client, seq, frames: toPieces([message])[0] };
}

describe('session host windows over device RPC', () => {
  it('keeps a replacement window open when the old asker detaches, then closes it with its own asker', async () => {
    const host = new FrameSessionHost();
    const reads: unknown[] = [];
    host.ipcMain.handle(echoChannel, (_event, seq) => { reads.push(seq); });
    const { handlers, dispose } = createSessionHostDeviceRpcHandlers({ host: () => host });
    const old = requestWithDetachment('old-asker');
    const current = requestWithDetachment('current-asker');
    const open = { client, protocol: REMOTE_PROTOCOL_VERSION };
    try {
      await handlers[SESSION_HOST_RPC.open]!(open, old.context);
      await handlers[SESSION_HOST_RPC.open]!(open, current.context);
      expect(old.unsubscribe).toHaveBeenCalledTimes(1);
      old.detach();

      expect(await handlers[SESSION_HOST_RPC.frame]!(frame(1), current.context)).toEqual({ result: { ok: true, now: expect.any(Number) } });
      expect(reads).toEqual([]);
      await handlers[SESSION_HOST_RPC.frame]!(frame(0), current.context);
      expect(reads).toEqual([0, 1]);

      current.detach();
      expect(current.unsubscribe).toHaveBeenCalledTimes(1);
      expect(await handlers[SESSION_HOST_RPC.frame]!(frame(2), current.context))
        .toMatchObject({ error: { code: 'not_open' } });
    } finally {
      dispose();
    }
  });

  it('normalizes an empty single-call result and keeps a host error code', async () => {
    const host = new FrameSessionHost();
    host.ipcMain.handle(echoChannel, (_event, fail) => {
      if (fail) throw Object.assign(new Error('Fixture read failed'), { code: 'fixture_read_failed' });
      return undefined;
    });
    const { handlers, dispose } = createSessionHostDeviceRpcHandlers({ host: () => host });
    const context = requestContext();
    try {
      const call = handlers[SESSION_HOST_RPC.call]!;
      expect(await call({ channel: echoChannel, args: [false] }, context))
        .toEqual({ result: { value: null, protocol: REMOTE_PROTOCOL_VERSION, now: expect.any(Number) } });
      expect(await call({ channel: echoChannel, args: [true] }, context))
        .toEqual({ error: { code: 'fixture_read_failed', message: 'Fixture read failed' } });
    } finally {
      dispose();
    }
  });
});
