import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { drawImagePreviews } from '@gugu/core/cloud/attachmentsApi'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, test } from 'vitest'
// @ts-expect-error — actual desktop MCP server, imported using the repository's module aliases.
import { createGuguImServer, serveToolsList } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'

const binding = process.env.GUGU_STICKER_LOOPBACK_BINDING

test.skipIf(!binding)('desktop Agent publishes through a separate loopback Auth/PostgREST authority fixture', async () => {
  expect(binding).toMatch(/^\/tmp\/gugu-sticker-mcp\.[A-Za-z0-9]+\/binding\.json$/)
  const input = JSON.parse(await readFile(binding!, 'utf8')) as { origin: string; actor: string; token: string; calls: Array<{ name: string; arguments: Record<string, unknown> }> }
  const endpoint = new URL(input.origin)
  expect(endpoint.protocol).toBe('http:')
  expect(endpoint.hostname).toBe('127.0.0.1')
  expect(Number(endpoint.port)).toBeGreaterThan(1024)
  const context = { agentId: input.actor, supabaseUrl: endpoint.origin, anonKey: 'fixture-public-key', getAccessToken: async () => input.token }
  // Dedicated isolated Vitest process: no native preview drawer/provider on this test path.
  // Exercise the normal optional-drawer failure (caught synchronously by the promise chain), not a pending job.
  const previewDisabled = new Error('native preview rendering is outside this authority test')
  drawImagePreviews({ draw: () => Promise.reject(previewDisabled), warn: error => expect(error).toBe(previewDisabled) })
  const server = createGuguImServer(() => context, { fetch, trackRequest: (request: Promise<unknown>) => request })
  serveToolsList(server, () => context)
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'sticker-delivery-authority-fixture', version: '1' })
  try {
    await Promise.all([server.connect(a), client.connect(b)])
    const receipts = []
    for (const call of input.calls) receipts.push(await client.callTool(call))
    await writeFile(join(dirname(binding!), 'receipts.json'), JSON.stringify(receipts), { mode: 0o600 })
  } finally { await client.close(); await server.close() }
})
