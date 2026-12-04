import { Writable } from 'node:stream';
import type {
  AuthMethod,
  InitializeRequest,
  InitializeResponse,
  McpServer,
} from '@agentclientprotocol/sdk';
import * as v2 from '@agentclientprotocol/sdk/experimental/v2';
import type { AcpAgentApi, AcpClientFactory, AcpProcessIo } from '@gugu/session-core/agents/plugins';
import { nodeReadableToWeb } from './acp-stdio';
import { cooperativeAcpMessages } from './acp-work-slice';
import { decodePermissionRequest, decodeV2SessionUpdate, decodeConfigOptions, type NormalizedEvent } from '@gugu/session-core/acp';

type PromptAdmission = { sessionId: string; observe(event: NormalizedEvent): void; cancel(): void };

/** ACP v2 stdio adapter. Native prompt receipts and foreground updates arrive independently. */
export function connectStdioAcpV2(
  io: AcpProcessIo, toClient: AcpClientFactory,
  decode: (update: v2.SessionUpdate) => NormalizedEvent = decodeV2SessionUpdate,
): AcpAgentApi {
  const stream = v2.ndJsonStream(
    Writable.toWeb(io.stdin) as WritableStream<Uint8Array>,
    nodeReadableToWeb(io.stdout),
  );
  const admissions = new Set<PromptAdmission>();
  const deliver = (sessionId: string, update: v2.SessionUpdate) => {
    const event = decode(update);
    for (const admission of admissions) if (admission.sessionId === sessionId) admission.observe(event);
    client.sessionEvent({ sessionId, event, trace: update });
  };

  const app = v2
    .client({ name: 'gugu' })
    .onNotification(v2.methods.client.session.update, ({ params }) => deliver(params.sessionId, params.update))
    .onRequest(v2.methods.client.session.requestPermission, async ({ params }) =>
      client.requestPermission(decodePermissionRequest(params)));
  const connection = app.connect({ ...stream, readable: cooperativeAcpMessages(stream.readable) });
  const agent = connection.agent;

  const api: AcpAgentApi = {
    // The SDK's v2 client refuses an agent that answers another version: initialize fails loudly.
    initialize: async (params) =>
      initializeResponse(await agent.request(v2.methods.agent.initialize, v2InitializeRequest(params))),
    async newSession(params) {
      const { mcpServers, ...rest } = params;
      const response = await agent.request(v2.methods.agent.session.new, {
        ...rest,
        mcpServers: mcpServers.map(v2McpServer),
      });
      return { sessionId: response.sessionId, ...setupResponse(response) };
    },
    async loadSession(params) {
      const { mcpServers, ...rest } = params;
      // #980 宿主说不重放(`_meta.history.replay === false`)⇒ 不带 replayFrom:ACP v2 里缺席就是「接回、不重放」。
      const history = (params._meta as { history?: { replay?: unknown } } | null | undefined)?.history;
      const replay = history?.replay !== false;
      const response = await agent.request(v2.methods.agent.session.resume, {
        ...rest,
        mcpServers: mcpServers.map(v2McpServer),
        ...(replay ? { replayFrom: { type: 'start' as const } } : {}),
      });
      return setupResponse(response);
    },
    async unstable_forkSession(params) {
      const { mcpServers, ...rest } = params;
      const response = await agent.request(v2.methods.agent.session.fork, {
        ...rest,
        ...(mcpServers ? { mcpServers: mcpServers.map(v2McpServer) } : {}),
      });
      return { sessionId: response.sessionId, ...setupResponse(response) };
    },
    listSessions: (params) => agent.request(v2.methods.agent.session.list, params),
    prompt: (params, dispatch) => promptWithAdmission(agent, admissions, params, dispatch),
    cancel(params) {
      for (const admission of admissions) if (admission.sessionId === params.sessionId) admission.cancel();
      return agent.notify(v2.methods.agent.session.cancel, params);
    },
    async steer(params) {
      const response = await agent.request<Record<string, unknown>>('_session/steering', {
        ...params, _meta: { steering: { idleBehavior: 'promptRequired', delivery: 'next' } },
      });
      if (response.outcome === 'injected' || response.outcome === 'promptRequired') return response.outcome;
      throw new Error(`ACP steering returned unsupported outcome '${String(response.outcome)}'`);
    },
    extMethod: (method, params) => agent.request<Record<string, unknown>>(method as v2.ExtensionMethod, params),
    async setSessionConfigOption(params) {
      // v2 tags every value. Keep the empty-list fallback at the wire boundary.
      const response: { configOptions?: readonly unknown[] | null } = await agent.request(v2.methods.agent.session.setConfigOption, {
        type: 'id',
        ...params,
      } as v2.SetSessionConfigOptionRequest);
      return { ...response, configOptions: decodeConfigOptions(response.configOptions ?? []) };
    },
    closeSession: (params) => agent.request(v2.methods.agent.session.close, params),
  };
  const client = toClient(api);
  return api;
}

/** The native prompt request raced against its admission deadline; native compaction suspends the deadline. */
async function promptWithAdmission(
  agent: v2.ClientContext,
  admissions: Set<PromptAdmission>,
  params: Parameters<AcpAgentApi['prompt']>[0],
  dispatch?: Parameters<AcpAgentApi['prompt']>[1],
): Promise<Awaited<ReturnType<AcpAgentApi['prompt']>>> {
  const request = agent.request(v2.methods.agent.session.prompt, params as v2.PromptRequest);
  const timeoutMs = dispatch?.admissionTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let compactionId: string | null = null;
  let sawCompaction = false;
  let sawUserEcho = false;
  const { promise: deadline, reject: fail } = Promise.withResolvers<never>();
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void agent.notify(v2.methods.agent.session.cancel, { sessionId: params.sessionId }).catch(() => undefined);
      fail(Object.assign(new Error(`Native prompt admission timed out after ${timeoutMs}ms`), { code: 'prompt_admission_timeout' }));
    }, timeoutMs);
  };
  const admission = {
    sessionId: params.sessionId,
    observe(event: NormalizedEvent) {
      if (event.kind === 'message' && event.role === 'user') sawUserEcho = true;
      if (event.kind === 'compaction') {
        if (event.status === 'in_progress' && compactionId === null) {
          compactionId = event.compactionId;
          sawCompaction = true;
          clearTimeout(timer);
        } else if ((event.status === 'completed' || event.status === 'failed') && compactionId === event.compactionId) {
          compactionId = null;
          arm();
        }
      } else if (compactionId !== null && event.kind === 'agent_state' && event.state === 'idle') {
        compactionId = null;
        // After an echo, still wait for the original receipt.
        if (sawUserEcho) return arm();
        clearTimeout(timer);
        fail(Object.assign(new Error(event.error?.message ?? 'Native turn ended before prompt acceptance'),
          event.error ?? { code: -32603 }));
      }
    },
    cancel() {
      if (sawCompaction) fail(new v2.RequestError(-32800, 'Request cancelled before acceptance'));
    },
  };
  if (timeoutMs !== undefined) { admissions.add(admission); arm(); }
  try {
    // A native compaction suspends this same deadline; only its receipt accepts the input.
    const receipt = await (timeoutMs === undefined ? request : Promise.race([request, deadline]));
    return { status: 'accepted', requestId: dispatch?.requestId ?? crypto.randomUUID(), ...receipt };
  } finally {
    clearTimeout(timer);
    admissions.delete(admission);
  }
}

function setupResponse(response: { configOptions?: v2.SessionConfigOption[] | null; availableCommands?: v2.AvailableCommand[] | null; _meta?: Record<string, unknown> | null }) {
  return {
    ...(response.configOptions ? { configOptions: decodeConfigOptions(response.configOptions) } : {}),
    ...(response.availableCommands ? { availableCommands: response.availableCommands } : {}),
    ...(response._meta ? { _meta: response._meta } : {}),
  };
}

/** v2 tags every transport; v1's stdio server has none. v2 has no SSE transport. */
function v2McpServer(server: McpServer): v2.McpServer {
  if ('type' in server && server.type === 'sse') {
    throw new Error(`MCP server ${server.name}: ACP v2 has no SSE transport`);
  }
  if ('type' in server && server.type === 'http') return server as v2.McpServer;
  return { ...(server as Extract<McpServer, { command: string }>), type: 'stdio' } as v2.McpServer;
}

/** The v2 `initialize` for the host's request: v2 has no client file system or terminals. */
function v2InitializeRequest(request: InitializeRequest): v2.InitializeRequest {
  const capabilities = request.clientCapabilities;
  return {
    protocolVersion: 2,
    info: request.clientInfo ?? { name: 'gugu', version: '1' },
    capabilities: {
      ...(capabilities?.auth?.terminal ? { auth: { terminal: {} } } : {}),
      _meta: { ...capabilities?._meta, asyncTasks: {} },
    },
    ...(request._meta ? { _meta: request._meta } : {}),
  };
}

/** Map handshake capabilities to the host port; session entities are decoded directly. */
function initializeResponse(response: v2.InitializeResponse): InitializeResponse {
  const session = response.capabilities?.session;
  return {
    protocolVersion: response.protocolVersion,
    agentInfo: response.info,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: {
        image: session?.prompt?.image != null,
        embeddedContext: session?.prompt?.embeddedContext != null,
      },
      sessionCapabilities: {
        ...(session?.fork ? { fork: {} } : {}),
        // Adapter extensions of session setup (e.g. initial config values) are declared here.
        ...(session?._meta ? { _meta: session._meta } : {}),
        // `session/list` and `session/close` are v2's baseline.
        close: {},
        list: {},
      },
      ...(response.capabilities?._meta ? { _meta: response.capabilities._meta } : {}),
    },
    authMethods: (response.authMethods ?? []).map(authMethod),
    ...(response._meta ? { _meta: response._meta } : {}),
  } as InitializeResponse;
}

function authMethod(method: v2.AuthMethod): AuthMethod {
  const { methodId, env, ...rest } = method as v2.AuthMethod & { env?: { name: string; value: string }[] };
  return {
    ...rest,
    id: methodId,
    ...(env ? { env: Object.fromEntries(env.map(({ name, value }) => [name, value])) } : {}),
  } as AuthMethod;
}
