import { Writable } from 'node:stream';
import type { SerializedError } from '@gugu/session-shared';
import { createAcpWorkSlice } from './acp-work-slice';
import { ClientSideConnection, ndJsonStream } from '@agentclientprotocol/sdk';
import { decodePermissionRequest, decodeSessionUpdate } from '@gugu/session-core/acp';
import type { AnyMessage, RequestPermissionRequest, SessionNotification } from '@agentclientprotocol/sdk';
import { createRequestActivity } from '@gugu/session-core/acp';
import type {
  AcpAgentApi,
  AcpClientFactory,
  AcpProcessIo,
  AcpSpawnContext,
  AcpSpawnResult,
  IAcpBehavior,
} from '@gugu/session-core/agents/plugins';

type NativeAcpSpawnResult = Omit<AcpSpawnResult, 'command'> & {
  command?: string;
};

// Negotiated extensions require their own identity fields; malformed frames
// retain the SDK error path. Every valid session update is decoded in wire order.
const LEGACY_SESSION_UPDATES = new Set([
  'subagent_spawned', 'subagent_state_update', 'async_task_spawned',
  'async_task_progress', 'async_task_state_update', 'compaction_update',
  'compaction_summary_chunk', 'notice',
]);

type NativeAcpOptions = {
  parsePromptUsage?: Parameters<typeof createRequestActivity>[3];
  /** Vendor prompt errors normalized before they reach the transcript or diagnostics. */
  normalizePromptError?: (cause: SerializedError) => SerializedError;
  /**
   * Answers a vendor permission request that needs no person: Gugu's own tools, for a harness with no way to declare
   * them approved up front (Claude's `allowedTools`, Codex's `default_tools_approval_mode`). Returns the option to select.
   */
  preApprove?: (request: RequestPermissionRequest) => string | undefined;
};

function configReply(message: AnyMessage): message is AnyMessage & { result: object } {
  return !('method' in message) && 'result' in message && !!message.result
    && typeof message.result === 'object' && ('configOptions' in message.result || 'modes' in message.result);
}

function routeSessionUpdates(
  source: ReadableStream<Uint8Array>,
  deliver: (notification: SessionNotification, order: number) => void,
  replyOrder: number[],
): ReadableStream<Uint8Array> {
  let order = 0;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const checkpoint = createAcpWorkSlice();
  const routeLine = (line: string): string | null => {
    let message: AnyMessage;
    try { message = JSON.parse(line) as typeof message; } catch { return line; }
    if (!message || typeof message !== 'object') return line;
    order++;
    if (configReply(message)) replyOrder.push(order);
    if (!('method' in message) || message.method !== 'session/update') return line;
    const params = message.params as SessionNotification | undefined;
    const update = params?.update as unknown as Record<string, unknown> | undefined;
    if (!params || !update) return line;
    const id = update.subagentSessionId ?? update.asyncTaskId ?? update.compactionId;
    // Malformed frames keep the SDK's loud rejection rather than becoming ignored events.
    if (typeof params.sessionId !== 'string'
      || (LEGACY_SESSION_UPDATES.has(String(update.sessionUpdate))
        && update.sessionUpdate !== 'notice' && (typeof id !== 'string' || !id))) return line;
    deliver(params, order);
    return null;
  };
  let buffered = '';
  return source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      buffered += decoder.decode(chunk, { stream: true });
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        const pending = checkpoint();
        if (pending) await pending;
        const routed = routeLine(line);
        if (routed !== null) controller.enqueue(encoder.encode(routed + '\n'));
      }
    },
    async flush(controller) {
      buffered += decoder.decode();
      if (buffered) {
        const pending = checkpoint();
        if (pending) await pending;
        const routed = routeLine(buffered);
        if (routed !== null) controller.enqueue(encoder.encode(routed));
      }
    },
  }));
}

export function connectStdioAcp(io: AcpProcessIo, toClient: AcpClientFactory, options: NativeAcpOptions = {}): AcpAgentApi {
  let client: ReturnType<AcpClientFactory>;
  let boundary: ReturnType<typeof createRequestActivity>;
  const orders = new WeakMap<object, number>();
  const replyOrder: number[] = [];
  const deliver = (params: SessionNotification, order: number): void => {
    const event = decodeSessionUpdate(params.update);
    if (event.kind === 'config' || event.kind === 'mode_selected' || event.kind === 'modes_state') orders.set(event, order);
    // Admission reads the provider's own events, before the client does.
    boundary.observe(params.sessionId);
    client.sessionEvent({ sessionId: params.sessionId, event, trace: params.update });
  };
  const stream = ndJsonStream(
    Writable.toWeb(io.stdin) as WritableStream<Uint8Array>,
    routeSessionUpdates(nodeReadableToWeb(io.stdout), deliver, replyOrder),
  );
  // ndJsonStream parses replies again, in FIFO order. Tag the actual SDK result, not the first parse
  // or the order the awaiting load happens to resume. Never send local metadata over the wire.
  const readable = stream.readable.pipeThrough(new TransformStream<AnyMessage, AnyMessage>({
    transform(message, controller) {
      if (configReply(message)) orders.set(message.result, replyOrder.shift()!);
      controller.enqueue(message);
    },
  }));
  new ClientSideConnection((agent) => {
    boundary = createRequestActivity(agent as ClientSideConnection, params => client.sessionEvent(params), options.normalizePromptError, options.parsePromptUsage);
    client = toClient(boundary.agent);
    return { ...client, sessionUpdate: () => { throw new Error('Session update bypassed ingress decoding'); }, requestPermission: async params => {
      const optionId = options.preApprove?.(params);
      return optionId ? { outcome: { outcome: 'selected', optionId } } : client.requestPermission(decodePermissionRequest(params));
    } };
  }, { ...stream, readable });
  const api = boundary!.agent;
  const initialize = api.initialize;
  // AIR belongs only to the v1 wire handshake.
  return new Proxy(api, { get(target, property) {
    if (property === 'configReportOrder') return orders;
    if (property === 'initialize') return (params: Parameters<AcpAgentApi['initialize']>[0]) => initialize({
      ...params,
      clientCapabilities: { ...params.clientCapabilities, _meta: {
        ...params.clientCapabilities?._meta,
        jetbrains: { air: { version: 1, capabilities: ['nativeSubagentSessions', 'asyncTasks'] } },
      } },
    });
    return Reflect.get(target, property);
  } });
}

export function nodeReadableToWeb(source: NodeJS.ReadableStream): ReadableStream<Uint8Array> {
  let cleanup = () => {};
  let settled = false;
  const checkpoint = createAcpWorkSlice();

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        action();
      };
      const onData = (chunk: Buffer | Uint8Array | string) => {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : Uint8Array.from(chunk);
        controller.enqueue(bytes);
        if ((controller.desiredSize ?? 1) <= 0) source.pause();
      };
      const onEnd = () => finish(() => controller.close());
      const onError = (error: Error) => finish(() => controller.error(error));
      cleanup = () => {
        source.off('data', onData);
        source.off('end', onEnd);
        source.off('error', onError);
      };
      source.on('data', onData);
      source.once('end', onEnd);
      source.once('error', onError);
    },
    async pull() {
      // Buffered replay otherwise advances entirely through promise/stream microtasks,
      // starving other sessions and host IPC even though every read is awaited.
      const pending = checkpoint();
      if (pending) {
        source.pause();
        await pending;
      }
      if (!settled) source.resume();
    },
    cancel(reason) {
      if (settled) return;
      settled = true;
      cleanup();
      const destroy = (source as NodeJS.ReadableStream & { destroy?: (error?: Error) => void }).destroy;
      destroy?.call(source, reason instanceof Error ? reason : undefined);
    },
  });
}

export function createNativeAcpBehavior(
  buildSpawn: (ctx: AcpSpawnContext) => NativeAcpSpawnResult,
  options: NativeAcpOptions = {},
): IAcpBehavior {
  return {
    buildSpawn: (ctx) => {
      const spawn = buildSpawn(ctx);
      return {
        command: spawn.command ?? ctx.cli,
        args: spawn.args,
        env: spawn.env,
        ...(spawn.harnessLog ? { harnessLog: spawn.harnessLog } : {}),
        ...(spawn.release ? { release: spawn.release } : {}),
      };
    },
    connect: (io, toClient) => connectStdioAcp(io, toClient, options),
  };
}
