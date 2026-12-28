import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { modelProtocolSchema, type ModelProtocol } from '@gugu/session-core/models/custom-model';
import { log } from '@main/lib/logger';
import { dataPath } from '@gugu/core/local/state/localData';
import { agentEndpointServer, EndpointPorts, listenStable, PrivateJsonFile, storedSecret } from '../../../../foundation/stable-endpoint';
import { proxyPlatformCredentialRequest } from '../../../../foundation/platform-credential/platform-credential-proxy';
import { previousModelCompaction, rewriteForSwitchedModel } from './model-switch-request';
import { reviewDivert } from './review-routes';

/**
 * `priority`: the session asked for Fast on a model and protocol that carry it. `serves` and `currentModel`: what
 * model-switch-request.ts needs, the latter only for a compaction with the previous model. `efforts`: the levels the
 * connection declares for a model.
 */
type Target = {
  endpoint: string; apiKey: string; priority?: boolean; serves?: (model: string) => boolean; currentModel?: string;
  efforts?: (model: string) => Promise<readonly string[]>;
};
type TargetResolver = (connectionId: string, protocol: ModelProtocol, routeId?: string, sessionId?: string, compaction?: { threadId?: string }) => Promise<Target | null>;
const reviewTarget = async (connectionId: string) => {
  const target = await pendingResolver?.(connectionId, 'anthropic-messages');
  return target ? { endpoint: target.endpoint, apiKey: target.apiKey } : null;
};
let pendingResolver: TargetResolver | undefined;
type Forwarder = { server: Server; endpoint: string; secret: string };
let pending: Promise<Forwarder> | undefined;

/**
 * @@@terminal-outlives-host - an engine in tmux keeps this address and its key after the app restarts (#6264), so both
 * come back: the port from endpoints.json, the keys from one stored secret. The user's model keys never go there.
 */
let dataDir: string | undefined;
export function keepCustomModelForwarder(directory: string | undefined): void { dataDir = directory; }

/** Listens again as soon as the app is up when an earlier run handed the address out: nothing else would start it. */
export async function restoreCustomModelForwarder(resolveTarget: TargetResolver): Promise<void> {
  if (dataDir && new EndpointPorts(dataDir).get(PORT_NAME) !== null) await customModelForwarder(resolveTarget);
}

/** One address per stored endpoint. */
export function customModelRoute(root: string, connectionId: string, protocol: ModelProtocol, routeId?: string): string {
  return `${root}/r/${connectionId}/${protocol}${routeId ? `~${routeId}` : ''}`;
}

/**
 * The address of a record whose protocol the bundled router converts. The router ends with the app and takes a new port
 * each time, so an engine is given this one, and the router behind it is started (again) when it is needed.
 */
export async function convertedModelRoute(resolveTarget: TargetResolver, providerId: string, connectionId: string, protocol: ModelProtocol, routeId?: string): Promise<string> {
  const { endpoint } = await customModelForwarder(resolveTarget);
  const route = customModelRoute('', connectionId, protocol, routeId);
  await converterFor(providerId, route);
  return `${endpoint}/c/${providerId}${route}`;
}

async function converterFor(providerId: string, route: string): Promise<string> {
  const { endpoint, secret } = await pending!;
  return (await import('./conversion-routers')).convertedBaseUrl(providerId, route, endpoint + route, localKey(secret));
}

export async function customModelForwarder(resolveTarget: TargetResolver): Promise<{ endpoint: string; apiKey: string }> {
  pendingResolver = resolveTarget;
  if (!pending) {
    const started = start(resolveTarget);
    pending = started;
    void started.catch(() => { if (pending === started) pending = undefined; });
  }
  const { endpoint, secret } = await pending;
  return { endpoint, apiKey: localKey(secret) };
}

/** The local key a session's harness sends; the same session always gets the same key. */
export async function customModelSessionKey(resolveTarget: TargetResolver, sessionId: string): Promise<string> {
  await customModelForwarder(resolveTarget);
  return localKey((await pending!).secret, sessionId);
}

const PORT_NAME = 'custom-models';
/**
 * A 43-character signature, then the session it names, so a request says which one sent it; without one it is the
 * process's own. No separator: the log redactors end an `sk-` key at the first character outside [A-Za-z0-9_-].
 */
const localKey = (secret: string, sessionId = '') =>
  `sk-gugu-${createHmac('sha256', secret).update(sessionId).digest('base64url')}${Buffer.from(sessionId).toString('base64url')}`;

/** Sets the priority tier whatever the harness put there (Codex sends `default` when its own Fast is off). */
export function withPriorityTier(raw: Buffer<ArrayBuffer>): Buffer<ArrayBuffer> {
  const body = jsonObject(raw);
  if (!body) return raw;
  return Buffer.from(JSON.stringify({ ...body, service_tier: 'priority' }));
}

/**
 * @@@effort-across-converter - the bundled router writes `reasoning_effort` only for o-series and gpt-5+ model names,
 * and never "xhigh". So the level crosses it in this header, which it passes on: read off the harness's Anthropic request
 * on the way in, written into the chat request on the way out when the connection declares it for that model.
 */
const EFFORT_HEADER = 'x-gugu-effort';

function jsonObject(raw: Buffer): Record<string, unknown> | null {
  let body: unknown;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return null; }
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
}

function requestedEffort(raw: Buffer): string | undefined {
  const effort = (jsonObject(raw)?.output_config as { effort?: unknown } | undefined)?.effort;
  return typeof effort === 'string' && /^[\w-]+$/.test(effort) ? effort : undefined;
}

async function withDeclaredEffort(raw: Buffer<ArrayBuffer>, effort: string, efforts: NonNullable<Target['efforts']>): Promise<Buffer<ArrayBuffer>> {
  const body = jsonObject(raw);
  if (typeof body?.model !== 'string' || !(await efforts(body.model)).includes(effort)) return raw;
  return Buffer.from(JSON.stringify({ ...body, reasoning_effort: effort }));
}

async function start(resolveTarget: TargetResolver): Promise<Forwarder> {
  const secret = storedSecret(dataDir ? new PrivateJsonFile(dataPath(dataDir, 'custom-model-secret.json')) : undefined);
  const server = agentEndpointServer((request, response) => {
    void forward(request, response, secret, resolveTarget).catch(() => {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
  });
  const { port } = await listenStable(server, { name: PORT_NAME, ports: dataDir ? new EndpointPorts(dataDir) : null, log });
  server.unref();
  return { server, endpoint: `http://127.0.0.1:${port}`, secret };
}

/** The process key (no session) or a session key, compared in constant time. */
function caller(supplied: string, secret: string): { sessionId?: string } | null {
  const sessionId = Buffer.from(supplied.match(/^sk-gugu-[\w-]{43}([\w-]*)$/)?.[1] ?? '', 'base64url').toString();
  const given = Buffer.from(supplied), expected = Buffer.from(localKey(secret, sessionId));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return sessionId ? { sessionId } : {};
}

function authenticatedCaller(request: IncomingMessage, url: URL, gemini: boolean, secret: string) {
  const auth = request.headers.authorization ?? request.headers['x-api-key'] ?? request.headers['x-goog-api-key']
    ?? (gemini ? url.searchParams.get('key') : undefined);
  return typeof auth === 'string' ? caller(auth.replace(/^Bearer /, ''), secret) : null;
}

function forwardPath(endpoint: string, suffix: string, gemini: boolean): string {
  // Native Gemini writers supply the version path themselves.
  return gemini && endpoint.endsWith('/v1beta') && suffix.startsWith('/v1beta/')
    ? suffix.slice('/v1beta'.length) : suffix;
}

async function forward(request: IncomingMessage, response: ServerResponse, secret: string, resolveTarget: TargetResolver): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const converted = url.pathname.match(/^\/c\/([^/]+)(\/r\/.*)$/);
  const route = (converted?.[2] ?? url.pathname).match(/^\/r\/([^/]+)\/([^/]+)(.*)$/);
  const [protocolName, routeId, ...unexpected] = (route?.[2] ?? '').split('~');
  const protocol = modelProtocolSchema.safeParse(protocolName);
  const gemini = protocol.success && protocol.data === 'gemini-generate-content';
  const from = authenticatedCaller(request, url, gemini, secret);
  if (!from) {
    response.writeHead(401).end();
    return;
  }
  if (!route || !protocol.success || unexpected.length || (routeId !== undefined && !/^[0-9a-f-]{36}$/i.test(routeId))) { response.writeHead(404).end(); return; }
  const target = await resolveTarget(route[1]!, protocol.data, routeId, from.sessionId, previousModelCompaction(request.headers) ?? undefined);
  if (!target) { response.writeHead(404).end(); return; }
  if (converted) {
    const base = await converterFor(converted[1]!, `/r/${route[1]}/${route[2]}`);
    let effort: string | undefined;
    await proxyPlatformCredentialRequest(request, response, {
      upstream: () => new URL(`${base}${route[3]}${url.search}`),
      credential: async () => localKey(secret),
      credentialHeaders: (key) => ({ authorization: `Bearer ${key}`, ...(effort ? { [EFFORT_HEADER]: effort } : {}) }),
      ...(request.method === 'POST' ? { body: (raw: Buffer<ArrayBuffer>) => { effort = requestedEffort(raw); return raw; } } : {}),
      maxRequestBytes: 50 * 1024 * 1024,
      warn: () => {},
    });
    return;
  }

  url.searchParams.delete('key');
  const endpoint = target.endpoint.replace(/\/$/, '');
  const suffix = route[3];
  const path = forwardPath(endpoint, suffix, gemini);
  await proxyPlatformCredentialRequest(request, response, {
    upstream: () => new URL(`${endpoint}${path}${url.search}`),
    localOnlyHeaders: new Set(['x-goog-api-key', 'x-gugu-actor-authorization', EFFORT_HEADER]),
    credential: async () => target.apiKey,
    credentialHeaders: (key): Record<string, string> => gemini ? { 'x-goog-api-key': key }
      : protocol.data === 'anthropic-messages' ? { authorization: `Bearer ${key}`, 'x-api-key': key }
        : { authorization: `Bearer ${key}` },
    maxRequestBytes: 50 * 1024 * 1024,
    ...requestBody(request, path, protocol.data, target),
    // A session's Auto mode reviewer on another of the user's connections (Anthropic wire only).
    ...(protocol.data === 'anthropic-messages' ? reviewDivert(from.sessionId, path, url.search, reviewTarget) : {}),
    warn: () => {}, // The caller receives the transport failure without logging provider data.
  });
}

/** Rewrites only what needs it: a GET has no body, and any other request passes through unread. */
function requestBody(request: IncomingMessage, path: string, protocol: ModelProtocol, target: Target): { body?: (raw: Buffer<ArrayBuffer>) => Promise<Buffer<ArrayBuffer>> } {
  const { priority, currentModel, serves, efforts } = target;
  const level = request.method === 'POST' && path.endsWith('/chat/completions') ? request.headers[EFFORT_HEADER] : undefined;
  const effort = typeof level === 'string' ? level : undefined;
  const responses = protocol === 'openai-responses';
  const switched = request.method === 'POST' && /\/(responses(\/compact)?|chat\/completions)$/.test(path) && (responses || currentModel);
  if (!switched && !priority && !effort) return {};
  return { body: async (raw) => {
    const sent = switched ? rewriteForSwitchedModel(raw, { responses, currentModel, serves,
      // warn: this logger drops anything quieter.
      onModelReplaced: (from, to) => log.warn('[custom-models] compaction sent to the current model', { from, to }) }) : raw;
    const tiered = priority ? withPriorityTier(sent) : sent;
    return effort && efforts ? withDeclaredEffort(tiered, effort, efforts) : tiered;
  } };
}

/** Stops listening. The next start takes the same port and keys when a directory keeps them. */
export function releaseCustomModelForwarders(): void {
  const started = pending;
  pending = undefined;
  void started?.then(({ server }) => { server.closeAllConnections(); server.close(); }, () => {});
}
