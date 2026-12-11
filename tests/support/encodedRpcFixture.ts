import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'

type RpcReply = { value: unknown; status?: number }
type RpcRequest = { route: string; body: Record<string, unknown> }
type RpcReceipt = { route: string; status: number; encodedBytes: number; afterRevision?: string; operations?: number }

/**
 * Test-only HTTP at a random loopback port. Count the actual gzip buffers written, not JSON length, request headers,
 * or transport overhead. The real PostgREST client / fetch read and decompress the HTTP response.
 */
export async function startEncodedRpcFixture(read: (request: RpcRequest) => RpcReply | Promise<RpcReply>) {
  const receipts: RpcReceipt[] = []
  const unexpected: string[] = []
  const server = createServer(async (request, response) => {
    const route = request.url?.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/)?.[1]
    try {
      if (request.method !== 'POST' || !route) throw new Error('unexpected RPC method or path')
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
      const { value, status = 200 } = await read({ route, body })
      if (response.destroyed) return
      const bytes = gzipSync(JSON.stringify(value))
      response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': bytes.byteLength })
      const afterRevision = typeof body.p_after_revision === 'string' ? body.p_after_revision : undefined
      const page = value as { operations?: unknown } | null
      const operations = Array.isArray(page?.operations) ? page.operations.length : undefined
      receipts.push({ route, status, encodedBytes: bytes.byteLength, afterRevision, operations })
      response.end(bytes)
    } catch (error) {
      unexpected.push(String(error))
      if (!response.destroyed) {
        response.writeHead(500, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ message: String(error) }))
      }
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('expected fixture TCP listener')
  const url = 'http://127.0.0.1:' + address.port
  return {
    url, receipts, unexpected,
    async close(): Promise<void> {
      const closing = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      server.closeAllConnections()
      await closing
    },
  }
}
