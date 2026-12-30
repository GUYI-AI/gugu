import { afterEach, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { getGlobalDispatcher } from 'undici';
import { connectionModelListSchema, customModelProtocolProbeSchema, unconfirmedProtocolsOf } from '@gugu/session-core/workspace-server/agent-config';
import { detectModelProtocol } from '@gugu/session-core/models/custom-model';
const logged = vi.hoisted(() => [] as unknown[]);
vi.mock('@main/lib/logger', () => ({ log: { info: (fields: unknown) => { logged.push(fields); }, warn: () => {} } }));
import { PROBE_OUTPUT_TOKENS, listEndpointModels, probeEndpointProtocols, askEndpointsForModel } from './connection-endpoint-probe';

const target = { endpoint: 'https://provider.test/v1', apiKey: 'dummy-key', protocol: 'openai-chat-completions' as const, env: {} };
const asked = (baseUrl: string) => [{ protocol: target.protocol, baseUrl }];
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const failingFetch = (error: unknown): typeof fetch => vi.fn(async () => { throw error; });

it.each([
  ['ENOTFOUND', 'dns'], ['EAI_AGAIN', 'dns'], ['ECONNREFUSED', 'connection-refused'],
  ['ETIMEDOUT', 'timeout'], ['UND_ERR_CONNECT_TIMEOUT', 'timeout'], ['UND_ERR_HEADERS_TIMEOUT', 'timeout'], ['UND_ERR_BODY_TIMEOUT', 'timeout'],
  ['CERT_HAS_EXPIRED', 'certificate'], ['DEPTH_ZERO_SELF_SIGNED_CERT', 'certificate'], ['ERR_TLS_CERT_ALTNAME_INVALID', 'certificate'],
  ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'certificate'], ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'certificate'],
] as const)('preserves nested %s as %s across list, named-model and protocol probing', async (code, reason) => {
  const error = new TypeError('private upstream text: dummy-key', { cause: new Error('private host', { cause: Object.assign(new Error('private cause'), { code }) }) });
  const fetcher = failingFetch(error);
  expect(connectionModelListSchema.parse(await listEndpointModels(target, fetcher))).toEqual({ kind: 'unlisted', reason });
  expect(await askEndpointsForModel(asked(target.endpoint), { ...target, modelId: 'model' }, fetcher)).toBe(reason);
  const result = await probeEndpointProtocols({ baseUrl: target.endpoint, apiKey: target.apiKey, env: {}, modelId: 'model' }, fetcher);
  expect(customModelProtocolProbeSchema.parse(result)).toEqual(result);
  expect(result.failures).toHaveLength(5);
  expect(result.failures.every((failure) => failure.reason === reason)).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(/private|dummy-key|ENOTFOUND/);
});

it('uses structured causes and aggregate errors, never guesses from error text', async () => {
  const error = new AggregateError([Object.assign(new Error('hidden'), { code: 'ECONNREFUSED' })], 'hidden');
  expect(await listEndpointModels(target, failingFetch(error))).toEqual({ kind: 'unlisted', reason: 'connection-refused' });
  const cyclic = new Error('ENOTFOUND ECONNREFUSED certificate timed out dummy-key');
  cyclic.cause = cyclic;
  expect(await listEndpointModels(target, failingFetch(cyclic))).toEqual({ kind: 'unlisted', reason: 'unreachable' });
});

it('classifies the actual deadline abort reason even if fetch rejects without a code', async () => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  const fetcher: typeof fetch = vi.fn(async (_url, init) => {
    const pending = new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new TypeError('fetch failed')), { once: true }));
    controller.abort(new DOMException('private deadline detail', 'TimeoutError'));
    return pending;
  });
  expect(await listEndpointModels(target, fetcher)).toEqual({ kind: 'unlisted', reason: 'timeout' });
  expect(timeout).toHaveBeenCalledWith(10_000);
});

it('keeps body transport failures distinct from malformed model-list JSON', async () => {
  const response = new Response();
  vi.spyOn(response, 'json').mockRejectedValue(new TypeError('hidden body error', { cause: { code: 'UND_ERR_BODY_TIMEOUT' } }));
  expect(await listEndpointModels(target, vi.fn(async () => response))).toEqual({ kind: 'unlisted', reason: 'timeout' });
  expect(await listEndpointModels(target, vi.fn(async () => new Response('not json')))).toEqual({ kind: 'unlisted', reason: 'no-list' });
});

it.each([401, 403, 404])('keeps HTTP %s separate from transport failures', async (status) => {
  expect(await listEndpointModels(target, vi.fn(async () => new Response('private provider response', { status })))).toEqual({ kind: 'unlisted', reason: status === 404 ? 'no-list' : 'unauthorized' });
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback TCP listener');
  return `http://127.0.0.1:${address.port}`;
}

const PROXIED_ORIGIN = 'origin.test';

async function origin(status = 200) {
  const requests: { url: string; key?: string }[] = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url ?? '', key: req.headers.authorization });
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'local-model' }] }));
  });
  const url = await listen(server);
  // Loopback always goes direct through the egress; the proxy tests ask for this name, which only the test proxy knows.
  return { url, named: url.replace('127.0.0.1', PROXIED_ORIGIN), requests };
}

async function proxy() {
  const tunnels: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((_req, res) => { res.writeHead(500); res.end(); });
  server.on('connect', (req, client, head) => {
    tunnels.push(req.url ?? '');
    const [host, port] = (req.url ?? '').split(':');
    // This test proxy must never open a non-loopback connection.
    if (host !== PROXIED_ORIGIN) { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); return; }
    const upstream = connect(Number(port), '127.0.0.1');
    for (const socket of [client, upstream]) {
      sockets.add(socket as Socket);
      socket.on('error', () => { client.destroy(); upstream.destroy(); });
      socket.on('close', () => sockets.delete(socket as Socket));
    }
    upstream.on('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      client.pipe(upstream); upstream.pipe(client);
    });
  });
  const url = await listen(server);
  cleanups.push(async () => { for (const socket of sockets) socket.destroy(); });
  return { url, tunnels };
}

it.each(['HTTP_PROXY', 'http_proxy', 'ALL_PROXY'] as const)('uses %s for real requests without changing global fetch or its dispatcher', async (name) => {
  const upstream = await origin();
  const gateway = await proxy();
  const dispatcher = getGlobalDispatcher();
  const originalFetch = globalThis.fetch;
  const env = { [name]: gateway.url };
  expect(await listEndpointModels({ ...target, endpoint: upstream.named, env })).toEqual({ kind: 'listed', models: ['local-model'] });
  expect(gateway.tunnels).toEqual([new URL(upstream.named).host]);
  expect(upstream.requests).toEqual([{ url: '/models', key: 'Bearer dummy-key' }]);
  expect(env).toEqual({ [name]: gateway.url });
  expect(getGlobalDispatcher()).toBe(dispatcher);
  expect(globalThis.fetch).toBe(originalFetch);
});

it('uses HTTPS_PROXY for an HTTPS destination instead of attempting DNS/direct access', async () => {
  const gateway = await proxy();
  expect(await listEndpointModels({ ...target, env: { HTTPS_PROXY: gateway.url } })).toEqual({ kind: 'unlisted', reason: 'proxy' });
  expect(gateway.tunnels).toEqual(['provider.test:443']);
});

it('fails at the configured proxy when old global fetch would silently reach a live origin', async () => {
  const upstream = await origin(401);
  const server = createServer();
  const badProxy = await listen(server);
  await cleanups.pop()?.(); // Keep a known closed local port; no external connection or timeout.
  vi.stubEnv('HTTP_PROXY', badProxy);
  vi.stubEnv('http_proxy', badProxy);
  vi.stubEnv('NODE_USE_ENV_PROXY', '');
  const direct = await fetch(upstream.url);
  expect(direct.status).toBe(401); // Negative control: the old fetch ignores this env.
  await direct.body?.cancel();
  expect(upstream.requests).toHaveLength(1);
  expect(await listEndpointModels({ ...target, endpoint: upstream.named, env: { HTTP_PROXY: badProxy } })).toEqual({ kind: 'unlisted', reason: 'connection-refused' });
  expect(upstream.requests).toHaveLength(1); // No silent direct fallback or credential delivery.
  expect(await listEndpointModels({ ...target, env: { HTTPS_PROXY: badProxy } })).toEqual({ kind: 'unlisted', reason: 'connection-refused' });
});

it('obeys NO_PROXY and lowercase precedence, and does not borrow ambient proxy values', async () => {
  const upstream = await origin();
  const gateway = await proxy();
  vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:1');
  vi.stubEnv('NO_PROXY', '*');
  expect(await listEndpointModels({ ...target, endpoint: upstream.named, env: { http_proxy: gateway.url, HTTP_PROXY: 'http://127.0.0.1:1', no_proxy: '', NO_PROXY: '*' } })).toMatchObject({ kind: 'listed' });
  expect(gateway.tunnels).toHaveLength(1);
  // Bypassed or unset, the request goes direct: the name does not resolve, and neither the gateway nor the ambient
  // (refusing) proxy sees it.
  expect(await listEndpointModels({ ...target, endpoint: upstream.named, env: { HTTP_PROXY: gateway.url, NO_PROXY: PROXIED_ORIGIN } })).toEqual({ kind: 'unlisted', reason: 'dns' });
  expect(gateway.tunnels).toHaveLength(1);
  expect(await listEndpointModels({ ...target, endpoint: upstream.named, env: {} })).toEqual({ kind: 'unlisted', reason: 'dns' });
  expect(upstream.requests).toHaveLength(1);
});

it.each(['ftp://127.0.0.1:1', 'not a proxy URL'])('refuses unsupported proxy %s without falling back to direct access', async (value) => {
  const upstream = await origin();
  expect(await listEndpointModels({ ...target, endpoint: upstream.named, env: { ALL_PROXY: value } })).toEqual({ kind: 'unlisted', reason: 'proxy' });
  expect(upstream.requests).toHaveLength(0);
});

it('reports a real redirect without following it or forwarding its key', async () => {
  const destination = await origin();
  const server = createServer((_req, res) => { res.writeHead(302, { location: destination.url }); res.end(); });
  const url = await listen(server);
  expect(await listEndpointModels({ ...target, endpoint: url })).toEqual({ kind: 'unlisted', reason: 'redirect' });
  expect(await askEndpointsForModel(asked(url), { ...target, modelId: 'model' })).toBe('redirect');
  expect(destination.requests).toHaveLength(0);
});

// What real providers answer a fake key (d22, 2026-11-26): most check the key before routing (DeepSeek, OpenRouter, Zhipu and
// Anthropic answer 401 on every path); OpenAI, Kimi, MiniMax and DashScope answer 404 on /messages, SiliconFlow on /responses.
const byPath = (statuses: Record<string, number>): typeof fetch => vi.fn(async (input: string | URL | Request) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new Response('{}', { status: statuses[new URL(url).pathname] ?? 404 });
});
it('records the paths that refused the key, in the order tried, so a refused address is added as one that exists', async () => {
  const result = await probeEndpointProtocols({ baseUrl: 'https://relay.test', apiKey: 'dummy-key', env: {}, modelId: 'model' }, byPath({
    '/v1/models': 401, '/models': 401, '/v1/messages': 401, '/v1/chat/completions': 404, '/v1/responses': 404,
  }));
  expect(customModelProtocolProbeSchema.parse(result)).toEqual(result);
  expect(result.endpoints).toEqual([]);
  expect(result.refused).toEqual([{ protocol: 'anthropic-messages', baseUrl: 'https://relay.test' }]);
  expect(result.failures).toContainEqual({ step: 'anthropic-messages', reason: 'unauthorized' });
});
it('a 401 under /v1 is kept when the bare address then answers 404, and an address that refuses every path lists OpenAI Chat first', async () => {
  const result = await probeEndpointProtocols({ baseUrl: 'https://relay.test', apiKey: 'dummy-key', env: {}, modelId: 'model' }, byPath({
    '/v1/chat/completions': 401, '/v1/responses': 401, '/messages': 401, '/v1/messages': 401, '/v1beta/models/model:generateContent': 401,
  }));
  expect(result.refused?.[0]).toEqual({ protocol: 'openai-chat-completions', baseUrl: 'https://relay.test/v1' });
  expect(result.failures).toContainEqual({ step: 'openai-chat-completions', reason: 'unauthorized' });
  const none = await probeEndpointProtocols({ baseUrl: 'https://relay.test/v1', apiKey: 'dummy-key', env: {}, modelId: 'model' }, byPath({ '/v1/models': 401 }));
  expect(none.refused).toBeUndefined();
});
// Anthropic's own API and Zhipu's Anthropic route answer 401 on every path with a refused key (measured above): only the
// address can tell, and it does, so these are added anyway as Anthropic, not as OpenAI Chat that their first session would fail on.
it.each([
  ['https://api.anthropic.com', { protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com' }],
  ['https://open.bigmodel.cn/api/anthropic', { protocol: 'anthropic-messages', baseUrl: 'https://open.bigmodel.cn/api/anthropic' }],
] as const)('%s, refusing the key on every path, is added anyway as Anthropic', async (baseUrl, first) => {
  const everywhere: typeof fetch = vi.fn(async () => new Response('{}', { status: 401 }));
  const result = await probeEndpointProtocols({ baseUrl, apiKey: 'dummy-key', env: {}, modelId: 'model', hint: detectModelProtocol(baseUrl) }, everywhere);
  expect(result.refused?.[0]).toEqual(first);
});

// #1552: a relay serving Chat through OpenAI Responses passed the Chat probe's max_tokens 1 on as max_output_tokens and was
// refused (Responses requires at least 16), so the address was saved without the protocol it does answer.
it('asks every generating probe for at least the 16 output tokens OpenAI Responses accepts', async () => {
  const bodies: { path: string; body: Record<string, unknown> }[] = [];
  const recording: typeof fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (init?.body) bodies.push({ path: new URL(url).pathname, body: JSON.parse(String(init.body)) });
    return new Response('{}', { status: 404 });
  });
  await probeEndpointProtocols({ baseUrl: 'https://relay.test/v1', apiKey: 'dummy-key', env: {}, modelId: 'model' }, recording);
  const limits = bodies.flatMap(({ path, body }) => {
    const generation = body.generationConfig as { maxOutputTokens?: number } | undefined;
    const limit = body.max_tokens ?? body.max_completion_tokens ?? body.max_output_tokens ?? generation?.maxOutputTokens;
    return limit === undefined ? [] : [[path, limit]];
  });
  expect(PROBE_OUTPUT_TOKENS).toBeGreaterThanOrEqual(16);
  expect(new Set(limits.map(([path]) => String(path).replace(/^\/v1(beta)?/, '')))).toEqual(new Set(['/chat/completions', '/responses', '/messages', '/models/model:generateContent']));
  expect(limits.every(([, limit]) => limit === PROBE_OUTPUT_TOKENS)).toBe(true);
});

// Google's two lists name a model as the resource `models/<id>`; only `<id>` is a model ID that a harness accepts.
const GOOGLE = 'https://generativelanguage.googleapis.com';
/** Only Google's two documented list paths answer, each to its own key header; every other path is 404. */
const google: typeof fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const headers = new Headers(init?.headers);
  if (url === `${GOOGLE}/v1beta/openai/models` && headers.has('authorization')) {
    return new Response(JSON.stringify({ object: 'list', data: [{ id: 'models/gemini-4-neon', object: 'model', owned_by: 'google' }] }), { status: 200 });
  }
  if (url === `${GOOGLE}/v1beta/models` && headers.has('x-goog-api-key')) {
    return new Response(JSON.stringify({ models: [{ name: 'models/gemini-4-neon', inputTokenLimit: 1000, supportedGenerationMethods: ['generateContent'] }] }), { status: 200 });
  }
  return new Response('{}', { status: 404 });
});

it('lists a model ID, not the resource name, from the Gemini preset address', async () => {
  await expect(listEndpointModels({ ...target, endpoint: `${GOOGLE}/v1beta/openai` }, google)).resolves.toEqual({ kind: 'listed', models: ['gemini-4-neon'] });
});

it.each([
  [`${GOOGLE}/v1beta/openai`, {}],
  [`${GOOGLE}/v1beta`, { windows: { 'gemini-4-neon': 1000 } }],
  [GOOGLE, { windows: { 'gemini-4-neon': 1000 } }],
])('lists a model ID for the typed address %s', async (baseUrl, stated) => {
  const probed = await probeEndpointProtocols({ baseUrl, apiKey: 'dummy-key', env: {}, listOnly: true }, google);
  expect(probed).toEqual({ endpoints: [], models: ['gemini-4-neon'], failures: [], ...stated });
});

it('keeps the IDs another OpenAI-compatible address lists, also where one begins with models/', async () => {
  const relay: typeof fetch = vi.fn(async () => new Response(JSON.stringify({ object: 'list', data: [
    { id: 'models/foo', context_length: 8000 }, { id: 'foo', context_length: 4000 },
  ] }), { status: 200 }));
  await expect(listEndpointModels(target, relay)).resolves.toEqual({
    kind: 'listed', models: ['foo', 'models/foo'], windows: { 'models/foo': 6000, foo: 3000 },
  });
});

// owner 2026-11-27: api.777358.xyz listed gemini-4-neon, then answered every protocol 404 model_not_found; the save reported
// "cannot reach this address" after about ten seconds of probing. The relay's own word is kept, and the other protocols not asked.
it.each([
  ['OpenAI relay', 404, '{"error":{"message":"Model \\"m\\" is not supported by any configured account in this group","type":"model_not_found"}}'],
  ['OpenAI', 404, '{"error":{"message":"The model `m` does not exist or you do not have access to it.","code":"model_not_found"}}'],
  ['Anthropic', 404, '{"type":"error","error":{"type":"not_found_error","message":"model: m"}}'],
  ['Gemini', 404, '{"error":{"code":404,"message":"models/m is not found for API version v1beta","status":"NOT_FOUND"}}'],
  // https://docs.volcengine.com/docs/ark/error-codes
  ['Volcengine Ark, outside the coding plan', 404, '{"error":{"code":"UnsupportedModel","message":"The requested model does not support the coding plan feature. Please refer to the documentation at https://www.volcengine.com/docs/82379/1925114 to select a compatible model.","param":"","type":""}}'],
  ['Volcengine Ark, not activated', 404, '{"error":{"code":"ModelNotOpen","message":"Your account 1 has not activated the model m. Please activate the model service in the Ark Console.","param":"","type":"NotFound"}}'],
] as const)('%s saying it does not offer the model is recorded where it said so, and that word is the answer', async (_name, status, body) => {
  const paths: string[] = [];
  const relay: typeof fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    paths.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    if (url.pathname === '/v1/models') return new Response(JSON.stringify({ object: 'list', data: [{ id: 'other' }, { id: 'm' }] }), { status: 200 });
    return new Response(body, { status });
  });
  const result = await probeEndpointProtocols({ baseUrl: 'https://relay.test', apiKey: 'dummy-key', env: {}, modelId: 'm' }, relay);
  expect(customModelProtocolProbeSchema.parse(result)).toEqual(result);
  expect(result).toMatchObject({ endpoints: [], models: ['m', 'other'], unserved: [{ protocol: 'openai-chat-completions', baseUrl: 'https://relay.test/v1' }] });
  expect(result.failures).toEqual([{ step: 'openai-chat-completions', reason: 'model-not-found' }]);
  // The protocols are asked side by side (gugu-dev#1617), so the others were asked too; their answers do not override it.
  expect(paths).toContain('POST /v1/chat/completions');
  expect(JSON.stringify(result)).not.toMatch(/configured account|does not exist|not_found_error|API version/);
});
it('a 404 that does not name the model is still a refused path, and probing goes on', async () => {
  const result = await probeEndpointProtocols({ baseUrl: 'https://relay.test/v1', apiKey: 'dummy-key', env: {}, modelId: 'm' },
    vi.fn(async () => new Response('{"error":"Not Found"}', { status: 404 })));
  expect(result.unserved).toBeUndefined();
  expect(result.failures.filter(({ step }) => step !== 'models').map(({ reason }) => reason)).toEqual(['refused', 'refused', 'refused', 'refused']);
});
it('a model one protocol carries is not hidden by another protocol saying it does not offer it', async () => {
  const later = await probeEndpointProtocols({ baseUrl: 'https://relay.test/v1', apiKey: 'dummy-key', env: {}, modelId: 'm' }, vi.fn(async (input: string | URL | Request) => {
    const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname;
    return path === '/v1/chat/completions' ? new Response('{}', { status: 200 })
      : new Response('{"error":{"type":"model_not_found","message":"no"}}', { status: 404 });
  }));
  expect(later.endpoints).toEqual([{ protocol: 'openai-chat-completions', baseUrl: 'https://relay.test/v1' }]);
  expect(later.unserved?.map(({ protocol }) => protocol)).toEqual(['anthropic-messages', 'openai-responses', 'gemini-generate-content']);
  expect(later.failures.map(({ step }) => step)).toEqual(['models', 'anthropic-messages', 'openai-responses', 'gemini-generate-content']);
});

// gugu-dev#1617: a relay whose first listed model this key cannot use showed no protocol at all, whatever model the person named.
const servesOnly = (served: string, paths: string[] = []): typeof fetch => vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  paths.push(`${init?.method ?? 'GET'} ${url.pathname}`);
  if (url.pathname.endsWith('/models')) return new Response(JSON.stringify({ object: 'list', data: [{ id: 'a-first' }, { id: served }] }), { status: 200 });
  const model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model;
  return url.pathname === '/v1/chat/completions' && model === served ? new Response('{}', { status: 200 }) : new Response('{"error":"bad"}', { status: 400 });
});
it('asks about the model the person named, not the first one the address lists', async () => {
  const named = await probeEndpointProtocols({ baseUrl: 'https://relay.test/v1', apiKey: 'dummy-key', env: {}, modelId: 'mine' }, servesOnly('mine'));
  expect(named.endpoints).toEqual([{ protocol: 'openai-chat-completions', baseUrl: 'https://relay.test/v1' }]);
  // Without a name the first listed model is all there is to ask about, and here it is not served.
  const unnamed = await probeEndpointProtocols({ baseUrl: 'https://relay.test/v1', apiKey: 'dummy-key', env: {} }, servesOnly('mine'));
  expect(unnamed.endpoints).toEqual([]);
});
it('asks every protocol side by side and ends at the deadline, reporting what has not answered as timed out', async () => {
  const hanging: typeof fetch = vi.fn((_input: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
  }));
  const result = await probeEndpointProtocols({ baseUrl: 'https://relay.test/v1', apiKey: 'dummy-key', env: {}, modelId: 'm' }, hanging, AbortSignal.timeout(200));
  expect(result.endpoints).toEqual([]);
  expect(result.failures.map(({ reason }) => reason)).toEqual(['timeout', 'timeout', 'timeout', 'timeout', 'timeout']);
  // Every protocol was already asked before the deadline: none waited for another.
  expect(vi.mocked(hanging).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(4);
});
it('a rate limit or gateway failure leaves the protocol unconfirmed, also when the other base then answers 404', async () => {
  const result = await probeEndpointProtocols({ baseUrl: 'https://relay.test', apiKey: 'dummy-key', env: {}, modelId: 'm' }, byPath({
    '/v1/messages': 200, '/v1/chat/completions': 503, '/v1/responses': 429,
  }));
  expect(customModelProtocolProbeSchema.parse(result)).toEqual(result);
  expect(result.endpoints).toEqual([{ protocol: 'anthropic-messages', baseUrl: 'https://relay.test' }]);
  expect(unconfirmedProtocolsOf(result)).toEqual(['openai-chat-completions', 'openai-responses']);
  expect(result.failures).toContainEqual({ step: 'gemini-generate-content', reason: 'refused' });
});
it('reads only the lists when asked for the list alone, sending no generating request', async () => {
  const paths: string[] = [];
  const result = await probeEndpointProtocols({ baseUrl: 'https://relay.test/v1', apiKey: 'dummy-key', env: {}, modelId: 'mine', listOnly: true }, servesOnly('mine', paths));
  expect(result).toEqual({ endpoints: [], models: ['a-first', 'mine'], failures: [] });
  expect(paths.every(path => path.startsWith('GET ') && path.endsWith('/models'))).toBe(true);
});
it('logs one line per request with the protocol, path, status or reason and time, never the key or host', async () => {
  logged.length = 0;
  await probeEndpointProtocols({ baseUrl: 'https://relay.test/v1', apiKey: 'dummy-key', env: {}, modelId: 'mine' }, servesOnly('mine'));
  expect(logged).toContainEqual(expect.objectContaining({ protocol: 'openai-chat-completions', method: 'POST', path: '/v1/chat/completions', status: 200, ms: expect.any(Number) }));
  expect(logged).toContainEqual(expect.objectContaining({ protocol: 'openai-responses', path: '/v1/responses', status: 400 }));
  expect(JSON.stringify(logged)).not.toMatch(/dummy-key|relay\.test/);
});

it('a model one known endpoint takes is served; otherwise the word that it is not offered comes before other refusals', async () => {
  const endpoints = [{ protocol: 'anthropic-messages', baseUrl: 'https://relay.test' }, { protocol: 'openai-chat-completions', baseUrl: 'https://relay.test/v1' }] as const;
  const ask = (messages: Response, chat: Response) => askEndpointsForModel(endpoints, { ...target, modelId: 'm' },
    vi.fn(async (input: string | URL | Request) => String(input).endsWith('/messages') ? messages : chat));
  const unserved = () => new Response('{"error":{"code":"UnsupportedModel"}}', { status: 404 });
  expect(await ask(unserved(), new Response('{}'))).toBe('connected');
  expect(await ask(new Response('{}', { status: 500 }), unserved())).toBe('model-not-found');
  expect(await ask(new Response('{}', { status: 500 }), new Response('{}', { status: 400 }))).toBe('refused');
  // One endpoint that gave no verdict keeps the other's refusal from being the answer.
  expect(await ask(new Response('{}', { status: 500 }), new Response('{}', { status: 429 }))).toBe('unavailable');
});
