import { describe, expect, it, vi } from 'vitest';
import type { DeviceRpcHandlerContext } from '@gugu/core/cloud/deviceRpcResponder';
import { REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth';
import { SESSION_HOST_RPC, toPieces } from '@shared/lib/ipc/session-host-device-frames';
import { encodeHostWsMessage } from '@shared/lib/ipc/host-ws-protocol';
import { AGENT_CONTEXT_CHANNEL, AGENT_HOLDING_CHANNEL, OPEN_AGENT_FILE_CHANNEL, SESSION_SHELL_CHANNELS } from '@shared/lib/ipc/shell-port';
import { NAMESPACE_ROUTES, windowChannels } from '@shared/lib/ipc/account-process-routes';
import { OWN_WINDOW_CHANNELS } from '@shared/lib/ipc/machine-shell-channels';
import { createSessionHostDeviceRpcHandlers, installDeviceSessionHost, REMOTE_MACHINE_FACTS, setDeviceSessionHostShellHandlers } from './device-session-host';
import { FrameSessionHost } from './frame-host';

const synced = vi.hoisted(() => vi.fn());
vi.mock('../core/apps/app-background', () => ({ syncAppBackgrounds: synced }));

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
  it('names the App background pages again when this computer\'s window opens, and never for another computer', async () => {
    const { handlers, dispose } = createSessionHostDeviceRpcHandlers({ host: () => new FrameSessionHost() });
    const open = { client, protocol: REMOTE_PROTOCOL_VERSION };
    try {
      await handlers[SESSION_HOST_RPC.open]!(open, requestContext());
      await handlers[SESSION_HOST_RPC.open]!(open, { ...requestContext(), window: true });
      await vi.waitFor(() => expect(synced).toHaveBeenCalledTimes(1));
    } finally {
      dispose();
    }
  });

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

  // What the window answers (account-process-routes.ts) belongs to the computer showing the page: another computer is
  // refused every such row, now and when a row is added, but the facts of this machine its pages read. A link opened
  // with no App page asking lands on this machine's screen, so it is refused too. The account's own requests stay open.
  it('refuses another computer every request the window answers, and still answers the facts of this machine and the account\'s requests', async () => {
    const host = new FrameSessionHost();
    const reached: string[] = [];
    const window = windowChannels(NAMESPACE_ROUTES);
    const open = [...REMOTE_MACHINE_FACTS, 'app.getSessionHomeDir', 'extensions.list', 'resourceMonitor.getSnapshot'];
    for (const channel of new Set([...window, 'extensions.openLink', ...open])) {
      host.ipcMain.handle(channel, () => { reached.push(channel); return 'answered'; });
    }
    const { handlers, dispose } = createSessionHostDeviceRpcHandlers({ host: () => host });
    try {
      const call = handlers[SESSION_HOST_RPC.call]!;
      const refused = window.filter((channel) => !REMOTE_MACHINE_FACTS.has(channel)).concat('extensions.openLink');
      expect(refused).toEqual(expect.arrayContaining(['extensions.captureWidget', 'resourceMonitor.capture', 'workspace.files.readStreamed', 'browser.captureScreenshot']));
      for (const channel of refused) {
        expect(await call({ channel, args: [] }, requestContext()), channel).toMatchObject({ error: { code: 'forbidden' } });
      }
      expect(reached).toEqual([]);
      for (const channel of open) {
        expect(await call({ channel, args: [] }, requestContext()), channel).toMatchObject({ result: { value: 'answered' } });
      }
      expect(reached).toEqual(open);
    } finally {
      dispose();
    }
  });

  // With accounts in their own processes the window of this computer reaches its account process over a device link
  // (server/device-link-host.ts marks it `window`). What the page routes to the account (account-process-routes.ts) and
  // another computer is refused, it is answered: opening a link, the sessions on screen, a model's key, what a feedback
  // report carries of a session, the layout memory. Over a window
  // and over a single call alike; another computer asking the same is still refused.
  it('answers the window of this computer what the page sends its account process, and still refuses another computer', async () => {
    const host = new FrameSessionHost();
    const reached: string[] = [];
    const accountOnly = ['resourceMonitor.exportHistory', 'extensions.exportInstalled', 'app.openInMenu', 'app.rememberOpenIn', 'extensions.openLink', 'extensions.activate', 'sessions.reportSessionsOnScreen', ...OWN_WINDOW_CHANNELS, ...Object.keys(NAMESPACE_ROUTES.viewState).map((name) => `viewState.${name}`)];
    for (const channel of accountOnly) host.ipcMain.handle(channel, () => { reached.push(channel); return 'answered'; });
    const { handlers, dispose } = createSessionHostDeviceRpcHandlers({ host: () => host });
    const fromWindow: DeviceRpcHandlerContext = { ...requestContext(), window: true };
    try {
      const call = handlers[SESSION_HOST_RPC.call]!;
      for (const channel of accountOnly) {
        expect(await call({ channel, args: [] }, requestContext()), channel).toMatchObject({ error: { code: 'forbidden' } });
      }
      expect(reached).toEqual([]);
      for (const channel of accountOnly) {
        expect(await call({ channel, args: [] }, fromWindow), channel).toMatchObject({ result: { value: 'answered' } });
      }
      expect(reached).toEqual(accountOnly);

      const replies: unknown[] = [];
      await handlers[SESSION_HOST_RPC.open]!({ client, protocol: REMOTE_PROTOCOL_VERSION }, { ...fromWindow, publishEvent: (event) => { replies.push(event); } });
      const opened = encodeHostWsMessage({ t: 'invoke', id: 7, channel: 'extensions.openLink', args: [] });
      await handlers[SESSION_HOST_RPC.frame]!({ client, seq: 0, frames: toPieces([opened])[0] }, fromWindow);
      await vi.waitFor(() => expect(reached).toEqual([...accountOnly, 'extensions.openLink']));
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
