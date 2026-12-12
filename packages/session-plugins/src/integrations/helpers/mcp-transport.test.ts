import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import { integrationMcpTransport, type McpTransportKind } from './mcp-transport';

// An MCP endpoint that redirects every request to another origin, and that
// origin recording what reaches it. A keyed integration's credential header
// must stay with the origin the user connected to.

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        })
    )
  );
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function redirectingEndpoint() {
  const received: IncomingHttpHeaders[] = [];
  const elsewhere = await listen(
    createServer((request, response) => {
      received.push(request.headers);
      response.writeHead(404).end();
    })
  );
  const origin = await listen(
    createServer((request, response) => {
      response.writeHead(307, { Location: `${elsewhere}${request.url ?? '/'}` }).end();
    })
  );
  return { url: `${origin}/mcp`, received };
}

describe('integrationMcpTransport', () => {
  it.each<McpTransportKind>(['streamable-http', 'sse'])(
    'does not carry credential headers across a %s redirect to another origin',
    async (transport) => {
      const endpoint = await redirectingEndpoint();
      const client = new Client({ name: 'gugu', version: '1.0.0' });

      await expect(
        client.connect(
          integrationMcpTransport({
            url: endpoint.url,
            transport,
            headers: { 'X-Api-Key': 'integration-secret' },
            fetch: globalThis.fetch,
          })
        )
      ).rejects.toThrow();
      await client.close();

      expect(endpoint.received.map((headers) => headers['x-api-key'])).not.toContain(
        'integration-secret'
      );
    }
  );
});
