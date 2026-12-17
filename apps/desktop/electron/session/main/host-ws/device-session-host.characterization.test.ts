import { describe, expect, it, vi } from 'vitest';
import type { DeviceRpcHandlerContext } from '@gugu/core/cloud/deviceRpcResponder';
import { REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth';
import { SESSION_HOST_RPC, toPieces } from '@shared/lib/ipc/session-host-device-frames';
import { encodeHostWsMessage } from '@shared/lib/ipc/host-ws-protocol';
import { AGENT_CONTEXT_CHANNEL, AGENT_HOLDING_CHANNEL, OPEN_AGENT_FILE_CHANNEL, SESSION_SHELL_CHANNELS } from '@shared/lib/ipc/shell-port';
import { createSessionHostDeviceRpcHandlers, installDeviceSessionHost, setDeviceSessionHostShellHandlers } from './device-session-host';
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

  // A widget capture reads pixels from a web contents of the computer showing the page, by its id: another computer
  // never gets it. Asking for this machine's Apps stays open.
  it('refuses another computer a capture of this screen\'s App widget, and still lists its Apps', async () => {
    const host = new FrameSessionHost();
    const captured: unknown[] = [];
    host.ipcMain.handle('extensions.captureWidget', (_event, args) => { captured.push(args); return 'data:image/png;base64,'; });
    host.ipcMain.handle('extensions.list', () => ['notes']);
    const { handlers, dispose } = createSessionHostDeviceRpcHandlers({ host: () => host });
    try {
      const call = handlers[SESSION_HOST_RPC.call]!;
      expect(await call({ channel: 'extensions.captureWidget', args: [{ webContentsId: 1, widgetId: 'w' }] }, requestContext()))
        .toMatchObject({ error: { code: 'forbidden' } });
      expect(captured).toEqual([]);
      expect(await call({ channel: 'extensions.list', args: [] }, requestContext()))
        .toMatchObject({ result: { value: ['notes'] } });
    } finally {
      dispose();
    }
  });

  // The machine holding an agent's session answers which session it maps to, whether it is held, and opens its file in
  // that session's pane: asked by this computer's window of its account process, and by another of the owner's
  // computers showing a session page of this machine. What only the computer showing the page answers stays closed.
  it('serves the agent questions of the machine holding the sessions to an asking device, and no window-only shell port', async () => {
    const host = installDeviceSessionHost({ appVersion: () => '0.0.0-test' });
    const shell = new Map<string, (event: unknown, ...args: unknown[]) => unknown>([
      [AGENT_CONTEXT_CHANNEL, (_event, agent) => ({ context: agent })],
      [AGENT_HOLDING_CHANNEL, () => ({ 'agent-1': 'held' })],
      [OPEN_AGENT_FILE_CHANNEL, (_event, agent, file) => ({ opened: `${agent}/${file}` })],
      [SESSION_SHELL_CHANNELS.fatalBoot, () => 'window-only'],
    ]);
    setDeviceSessionHostShellHandlers((channel) => shell.get(channel));
    const { handlers, dispose } = createSessionHostDeviceRpcHandlers({ host: () => host });
    try {
      const call = handlers[SESSION_HOST_RPC.call]!;
      const value = async (channel: string, args: unknown[]) => ((await call({ channel, args }, requestContext())) as { result: { value: unknown } }).result.value;
      expect(await value(AGENT_CONTEXT_CHANNEL, ['agent-1'])).toEqual({ context: 'agent-1' });
      expect(await value(AGENT_HOLDING_CHANNEL, [[]])).toEqual({ 'agent-1': 'held' });
      expect(await value(OPEN_AGENT_FILE_CHANNEL, ['agent-1', 'notes.md'])).toEqual({ opened: 'agent-1/notes.md' });
      expect(await call({ channel: SESSION_SHELL_CHANNELS.fatalBoot, args: [] }, requestContext())).toMatchObject({ error: expect.anything() });
    } finally {
      setDeviceSessionHostShellHandlers(null);
      dispose();
    }
  });
});
