import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { redactAll } from '@gugu/session-shared/logger';
import { initLogging } from '../../../../foundation/lib/logger';
import { filterPermissionResult } from '../../../../permissions/result-filter';
import { convertedModelRoute, customModelForwarder, customModelRoute, customModelSessionKey, keepCustomModelForwarder, releaseCustomModelForwarders, restoreCustomModelForwarder, withPriorityTier } from './custom-model-forwarder';
const converter = vi.hoisted(() => ({ convertedBaseUrl: vi.fn() }));
vi.mock('./conversion-routers', () => converter);
const upstreams: Server[] = [];
afterEach(async () => { releaseCustomModelForwarders(); await Promise.all(upstreams.splice(0).map((server) => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }))); });
async function upstream(handler: RequestListener) {
  const server = createServer(handler); upstreams.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
it('authenticates the process-local token and keeps independent record routes', async () => {
  let auth: string | undefined, body = '', path = '';
  const bytes = 'event: message\ndata: {"tool":{"name":"Bash","input":"echo hello"}}\n\ndata: [DONE]\n\n';
  const endpoint = await upstream(async (request, response) => {
    auth = request.headers.authorization; path = request.url!;
    for await (const chunk of request) body += chunk;
    response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(bytes.slice(0, 25)); response.end(bytes.slice(25));
  });
  const resolve = async (id: string) => id === 'a' ? { endpoint: endpoint + '/v1', apiKey: 'provider-secret' }
    : id === 'b' ? { endpoint: endpoint + '/other', apiKey: 'other-secret' } : null;
  const local = await customModelForwarder(resolve);
  expect(await customModelForwarder(resolve)).toEqual(local);
  expect(JSON.stringify(local)).not.toContain('provider-secret');
  const a = customModelRoute(local.endpoint, 'a', 'openai-responses');
  const b = customModelRoute(local.endpoint, 'b', 'openai-responses');
  const missing = customModelRoute(local.endpoint, 'missing', 'openai-responses');
  const headers = { authorization: `Bearer ${local.apiKey}`, 'content-type': 'application/json' };
  expect((await fetch(a + '/responses', { headers: { authorization: 'Bearer incorrect' } })).status).toBe(401);
  expect((await fetch(missing + '/responses', { headers })).status).toBe(404);
  const response = await fetch(a + '/responses', { method: 'POST', headers, body: '{"model":"m","stream":true}' });
  expect(await response.text()).toBe(bytes); expect(auth).toBe('Bearer provider-secret'); expect(path).toBe('/v1/responses'); expect(body).toBe('{"model":"m","stream":true}');
  const other = await fetch(b + '/responses', { method: 'POST', headers, body: '{"model":"m"}' });
  expect(await other.text()).toBe(bytes); expect(auth).toBe('Bearer other-secret'); expect(path).toBe('/other/responses');
  releaseCustomModelForwarders(); await Promise.resolve();
  await expect(fetch(a + '/responses')).rejects.toThrow();
});
it.each(['anthropic-messages', 'gemini-generate-content'] as const)('%s substitutes its provider header and never forwards local query authentication', async (protocol) => {
  let seen: Record<string, unknown> = {};
  const endpoint = await upstream((request, response) => { seen = { headers: request.headers, path: request.url }; response.writeHead(401); response.end('provider refused'); });
  const local = await customModelForwarder(async () => ({ endpoint, apiKey: 'real-key' }));
  const header = protocol === 'anthropic-messages' ? 'x-api-key' : 'x-goog-api-key';
  const response = await fetch(customModelRoute(local.endpoint, 'record', protocol) + '/v1/messages?key=placeholder', { headers: { [header]: local.apiKey } });
  expect(response.status).toBe(401); expect(await response.text()).toBe('provider refused');
  expect((seen.headers as Record<string, unknown>)[header]).toBe('real-key'); expect(seen.path).toBe('/v1/messages');
});
it('accepts a Gemini local query key and joins a versioned endpoint once', async () => {
  const endpoint = await upstream((request, response) => {
    response.end(JSON.stringify({ path: request.url, key: request.headers['x-goog-api-key'] }));
  });
  const local = await customModelForwarder(async () => ({ endpoint: endpoint + '/prefix/v1beta', apiKey: 'provider-key' }));
  const route = customModelRoute(local.endpoint, 'record', 'gemini-generate-content');
  const response = await fetch(route + '/v1beta/models/m:streamGenerateContent?alt=sse&key=' + local.apiKey);
  expect(await response.json()).toEqual({ path: '/prefix/v1beta/models/m:streamGenerateContent?alt=sse', key: 'provider-key' });
});
it('a session key names its session to the resolver, and a priority target overwrites the tier the harness sent', async () => {
  const bodies: string[] = [];
  const endpoint = await upstream(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    bodies.push(body); response.end('{}');
  });
  const asked: (string | undefined)[] = [];
  const resolve = async (_id: string, _protocol: string, _route?: string, sessionId?: string) => {
    asked.push(sessionId);
    return { endpoint, apiKey: 'provider-key', ...(sessionId === 'fast' ? { priority: true } : {}) };
  };
  const local = await customModelForwarder(resolve);
  const fast = await customModelSessionKey(resolve, 'fast');
  const plain = await customModelSessionKey(resolve, 'plain');
  expect(await customModelSessionKey(resolve, 'fast')).toBe(fast);
  expect(new Set([local.apiKey, fast, plain]).size).toBe(3);
  const route = customModelRoute(local.endpoint, 'record', 'openai-responses') + '/responses';
  const send = (key: string) => fetch(route, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{"model":"m","service_tier":"default"}' });
  for (const key of [fast, plain, local.apiKey]) expect((await send(key)).status).toBe(200);
  expect(asked).toEqual(['fast', 'plain', undefined]);
  expect(bodies.map((body) => JSON.parse(body).service_tier)).toEqual(['priority', 'default', 'default']);
  expect(JSON.parse(bodies[0]!).model).toBe('m');
});
it('no part of a local key gets past the log redactors', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'gugu-forwarder-'));
  const mainLog = (text: string) => {
    initLogging({ dir: directory, stdout: false }).error(text);
    return JSON.parse(readFileSync(join(directory, 'gugu-main.log'), 'utf8').trim().split('\n').at(-1)!).msg;
  };
  const resolve = async () => null;
  const own = (await customModelForwarder(resolve)).apiKey;
  for (const key of [own, await customModelSessionKey(resolve, 'conv_1f0c')]) {
    const signature = key.slice('sk-gugu-'.length, 'sk-gugu-'.length + 43);
    for (const redact of [redactAll, mainLog, filterPermissionResult]) {
      const written = String(redact(`request failed: ${key} refused`));
      expect(written).toMatch(/refused$/);
      for (let at = 0; at + 6 <= signature.length; at++) expect(written).not.toContain(signature.slice(at, at + 6));
    }
  }
  rmSync(directory, { recursive: true, force: true });
});
it('leaves a body that is not a JSON object as it was', () => {
  for (const raw of ['not json', '[1,2]', 'null', '']) expect(withPriorityTier(Buffer.from(raw)).toString()).toBe(raw);
  expect(JSON.parse(withPriorityTier(Buffer.from('{"input":"hi"}')).toString())).toEqual({ input: 'hi', service_tier: 'priority' });
});

it('an engine that outlived the app keeps its address and key; the model key is not written down', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'gugu-forwarder-'));
  try {
    keepCustomModelForwarder(directory);
    const asked: (string | undefined)[] = [];
    const endpoint = await upstream((_request, response) => { response.end('answered'); });
    const resolve = async (_id: string, _protocol: string, _route?: string, sessionId?: string) => { asked.push(sessionId); return { endpoint, apiKey: 'provider-secret' }; };
    await restoreCustomModelForwarder(resolve);
    expect(readdirSync(directory)).toEqual([]); // Nothing was handed out yet, so nothing listens.
    const route = customModelRoute((await customModelForwarder(resolve)).endpoint, 'record', 'openai-responses') + '/responses';
    const key = await customModelSessionKey(resolve, 'terminal');
    const send = (supplied: string) => fetch(route, { method: 'POST', headers: { authorization: `Bearer ${supplied}` }, body: '{"model":"m"}' });
    expect(await (await send(key)).text()).toBe('answered');
    releaseCustomModelForwarders(); await Promise.resolve();
    await expect(send(key)).rejects.toThrow();

    await restoreCustomModelForwarder(resolve);
    expect(await (await send(key)).text()).toBe('answered');
    expect(asked).toEqual(['terminal', 'terminal']);
    expect((await send(key.replace('sk-gugu-', 'sk-gugu-AA'))).status).toBe(401);
    for (const file of readdirSync(directory)) {
      expect(readFileSync(join(directory, file), 'utf8')).not.toContain('provider-secret');
      if (process.platform !== 'win32') expect(statSync(join(directory, file)).mode & 0o777).toBe(0o600);
    }
  } finally { keepCustomModelForwarder(undefined); rmSync(directory, { recursive: true, force: true }); }
});

it('an engine on a converted protocol keeps its address while the router behind it takes a new port', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'custom-forwarder-'));
  const resolve = async (id: string) => id === 'record' ? { endpoint: 'http://127.0.0.1:1', apiKey: 'provider-key' } : null;
  const seen: string[] = [];
  const router = (name: string) => upstream((request, response) => { seen.push(`${name} ${request.url}`); response.end(name); });
  keepCustomModelForwarder(directory);
  try {
    converter.convertedBaseUrl.mockResolvedValue(`${await router('first')}/v1`);
    const address = await convertedModelRoute(resolve, 'codex', 'record', 'anthropic-messages');
    const { endpoint, apiKey } = await customModelForwarder(resolve);
    expect(converter.convertedBaseUrl).toHaveBeenLastCalledWith('codex', '/r/record/anthropic-messages', `${endpoint}/r/record/anthropic-messages`, apiKey);
    const send = (key: string) => fetch(`${address}/responses?beta=1`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{}' });
    expect(await (await send(apiKey)).text()).toBe('first');
    expect((await send('wrong')).status).toBe(401);
    // No converter is started for a record that is gone.
    const started = converter.convertedBaseUrl.mock.calls.length;
    expect((await fetch(address.replace('/record/', '/gone/'), { headers: { authorization: `Bearer ${apiKey}` } })).status).toBe(404);
    expect(converter.convertedBaseUrl).toHaveBeenCalledTimes(started);

    releaseCustomModelForwarders();
    converter.convertedBaseUrl.mockResolvedValue(`${await router('second')}/v1`);
    await vi.waitFor(() => expect(send(apiKey)).rejects.toThrow());
    await restoreCustomModelForwarder(resolve);
    expect(await (await send(apiKey)).text()).toBe('second');
    expect(seen).toEqual(['first /v1/responses?beta=1', 'second /v1/responses?beta=1']);
  } finally { keepCustomModelForwarder(undefined); rmSync(directory, { recursive: true, force: true }); }
});

it('the effort a converted request asks for reaches the chat endpoint when the model declares that level', async () => {
  const sent: { body: Record<string, unknown>; headers: Record<string, unknown> }[] = [];
  const provider = await upstream(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    sent.push({ body: JSON.parse(body), headers: request.headers }); response.end('{}');
  });
  const resolve = async () => ({ endpoint: provider, apiKey: 'provider-key', efforts: async (model: string) => model === 'm' ? ['low', 'xhigh'] : [] });
  // Stands for the bundled router: it writes its own chat body, calls the record's route and passes the headers on.
  converter.convertedBaseUrl.mockImplementation(async (_provider: string, _id: string, back: string, relayKey: string) => upstream(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const { authorization: _local, host: _host, 'content-length': _length, 'transfer-encoding': _encoding, connection: _connection, ...headers } = request.headers as Record<string, string>;
    const answer = await fetch(`${back}/chat/completions`, { method: 'POST', headers: { ...headers, authorization: `Bearer ${relayKey}` }, body: JSON.stringify({ model: JSON.parse(raw).model, messages: [] }) });
    response.writeHead(answer.status).end(await answer.text());
  }));
  const address = await convertedModelRoute(resolve, 'claude', 'record', 'openai-chat-completions');
  const { apiKey } = await customModelForwarder(resolve);
  for (const [model, output_config] of [['m', { effort: 'low' }], ['m', { effort: 'xhigh' }], ['m', { effort: 'max' }], ['other', { effort: 'low' }], ['m', undefined]] as const) {
    const answer = await fetch(`${address}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ model, output_config }) });
    expect(answer.status).toBe(200);
  }
  expect(sent.map(({ body }) => body.reasoning_effort)).toEqual(['low', 'xhigh', undefined, undefined, undefined]);
  expect(sent.filter(({ headers }) => 'x-gugu-effort' in headers)).toEqual([]);
});
