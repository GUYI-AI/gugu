// Web sign-in of a library connector against a real OAuth server and MCP server on 127.0.0.1: the real SDK, the real
// check and the forwarder a session uses. Only the browser, the stores and Electron are stand-ins.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
const secrets = new Map<string, string>();
vi.mock('@main/db/kv', () => ({
  KV: class {
    async get(key: string) { return store.get(key) ?? null; }
    async setOrThrow(key: string, value: unknown) { store.set(key, structuredClone(value)); }
  },
}));
vi.mock('@main/db/client', () => ({ db: { transaction: (run: () => unknown) => run() } }));
vi.mock('@main/core/secrets/encrypted-app-secrets-store', () => ({
  encryptedAppSecretsStore: {
    getSecret: async (key: string) => secrets.get(key) ?? null,
    setSecret: async (key: string, value: string) => void secrets.set(key, value),
    deleteSecret: async (key: string) => void secrets.delete(key),
    readyToSave: async () => {},
    sealedSecret: (_db: unknown, key: string) => secrets.get(key) ?? null,
    atomicSecretCompareAndSwap: async (_db: unknown, key: string, sealed: string, value: string) => () => secrets.get(key) === sealed && !!secrets.set(key, value),
  },
}));
const openExternal = vi.fn<(url: string) => Promise<void>>();
vi.mock('electron', () => ({ shell: { openExternal: (url: string) => openExternal(url) }, app: { getPath: () => '' } }));
vi.mock('@main/worker-manifest', () => ({ guguMcpStdioRelayEntryPath: () => '/app/gugu-mcp-stdio-relay.mjs' }));
vi.mock('../mcp/services/McpService', () => ({ mcpService: {} }));

const { McpLibraryService } = await import('./service');
const { buildIntegrationBridge, createIntegrationMcpHost } = await import('../../../../integration-mcp-bridge');

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
});

const bodyOf = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
};

/** A connector that wants a sign-in: its own authorization server, and an MCP endpoint that takes only live tokens. */
async function startConnector() {
  const live = new Set<string>();
  const connector = { url: '', issued: 0, refreshable: true, live };
  let base = '';
  const server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? '/', base).pathname;
      const json = (status: number, value: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(value));
      };
      if (path === '/mcp') {
        if (!live.has((request.headers.authorization ?? '').replace('Bearer ', ''))) {
          response.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
          return;
        }
        const mcp = new McpServer({ name: 'docs', version: '1.0.0' });
        mcp.registerTool('search', { description: 'Search the docs' }, async () => ({ content: [{ type: 'text', text: 'found' }] }));
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        response.on('close', () => void mcp.close());
        await mcp.connect(transport);
        await transport.handleRequest(request, response);
      } else if (path.startsWith('/.well-known/oauth-protected-resource')) {
        json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
      } else if (path === '/.well-known/oauth-authorization-server') {
        json(200, {
          issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
        });
      } else if (path === '/register') {
        json(201, { ...(JSON.parse(await bodyOf(request)) as object), client_id: 'client-1' });
      } else if (path === '/token') {
        const form = new URLSearchParams(await bodyOf(request));
        if (form.get('grant_type') === 'refresh_token' && !connector.refreshable) return json(400, { error: 'invalid_grant' });
        connector.issued += 1;
        live.clear();
        live.add(`access-${connector.issued}`);
        json(200, { access_token: `access-${connector.issued}`, token_type: 'bearer', refresh_token: 'refresh', expires_in: 3600 });
      } else {
        response.writeHead(404).end();
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  connector.url = `${base}/mcp`;
  servers.push(server);
  return connector;
}

/** Plays the person on the authorization page. */
const answer = (params: Record<string, string>) => async (target: string) => {
  const page = new URL(target);
  const redirect = new URL(page.searchParams.get('redirect_uri')!);
  redirect.search = new URLSearchParams({ state: page.searchParams.get('state')!, ...params }).toString();
  void fetch(redirect);
};

const entry = (url: string) => ({ name: 'docs', transport: 'http' as const, url, enabledByDefault: true, auth: 'oauth' as const });

describe('library connector web sign-in', () => {
  let service: InstanceType<typeof McpLibraryService>;
  beforeEach(() => {
    store.clear();
    secrets.clear();
    openExternal.mockReset().mockImplementation(answer({ code: 'code-1' }));
    service = new McpLibraryService();
  });

  it('adds the entry only once the person allows it, and keeps no token in the list', async () => {
    const connector = await startConnector();

    expect(await service.signIn(entry(connector.url))).toEqual({ status: 'ok' });
    expect(openExternal).toHaveBeenCalledOnce();
    const [saved] = await service.list();
    expect(saved).toMatchObject({ name: 'docs', auth: 'oauth', check: { status: 'ok', tools: [{ name: 'search' }] } });
    expect(JSON.stringify(saved)).not.toContain('access-1');
    expect(secrets.size).toBe(1);

    await service.remove('docs');
    expect(secrets.size).toBe(0);
  });

  it('leaves nothing behind when they refuse, or give up', async () => {
    const connector = await startConnector();
    openExternal.mockImplementation(answer({ error: 'access_denied' }));
    expect(await service.signIn(entry(connector.url))).toEqual({ status: 'denied' });

    openExternal.mockImplementation(async () => service.cancelSignIn('docs'));
    expect(await service.signIn(entry(connector.url))).toEqual({ status: 'cancelled' });

    expect(await service.list()).toEqual([]);
    expect(secrets.size).toBe(0);
  });

  it('gives a session its tools through the forwarder, renewing without a page', async () => {
    const connector = await startConnector();
    await service.signIn(entry(connector.url));
    openExternal.mockClear();

    const host = createIntegrationMcpHost();
    const [grant] = await buildIntegrationBridge(host, 'taskpage:s:library:docs', 'owner', 'agent', [
      { integrationId: 'docs', bare: true, upstream: { kind: 'remote', endpoint: () => service.signedInEndpoint('docs') } },
    ]);
    const client = new Client({ name: 'agent', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(grant!.url), {
      requestInit: { headers: Object.fromEntries(grant!.headers!.map(({ name, value }) => [name, value])) },
    }));
    try {
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['search']);
      // The token stops being taken before its time: the next call renews and goes through.
      connector.live.clear();
      expect(await client.callTool({ name: 'search', arguments: {} })).toMatchObject({ content: [{ text: 'found' }] });
      expect(connector.issued).toBe(2);
    } finally {
      await client.close();
      await host.dispose();
    }
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('says the sign-in expired, and opens no page by itself', async () => {
    const connector = await startConnector();
    await service.signIn(entry(connector.url));
    openExternal.mockClear();
    connector.live.clear();
    connector.refreshable = false;

    const endpoint = await service.signedInEndpoint('docs');
    expect((await endpoint.fetch(endpoint.url, { method: 'POST', headers: endpoint.headers })).status).toBe(401);
    await expect(service.signedInEndpoint('docs')).rejects.toThrow(/Connect again/);
    expect((await service.list())[0]!.check).toMatchObject({ status: 'needs-login' });
    expect(await service.check('docs')).toMatchObject({ status: 'needs-login' });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('keeps the sign-in to the address it was made for', async () => {
    const connector = await startConnector();
    await service.signIn(entry(connector.url));
    const [saved] = await service.list();
    await service.update({ ...saved!, url: 'https://elsewhere.example/mcp' });
    expect((await service.list())[0]!.auth).toBeUndefined();
    expect(secrets.size).toBe(0);
  });
});
