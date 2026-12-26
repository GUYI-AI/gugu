import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { expect, it, vi } from 'vitest'
import { OpencodeServeSession } from '../../../../apps/desktop/electron/sessionpage/opencode-serve-attach-transport'
import { TmuxBackend } from '../../../../apps/desktop/electron/sessionpage/tmux-backend'

const sessionId = 'ses_fixture'

async function withServe(status: number, run: (serve: OpencodeServeSession, posted: Promise<void>,
  emit: (type: string, fields?: object) => void, edge: ReturnType<typeof vi.fn>, endStream: () => Promise<void>) => Promise<void>, turnStartTimeoutMs?: number) {
  let stream: ServerResponse
  const posted = Promise.withResolvers<void>()
  const server = createServer((req, res) => {
    switch (req.url) {
      case '/global/health': res.end(); break
      case `/session/${sessionId}`: res.end(JSON.stringify({ id: sessionId, agent: 'build' })); break
      case '/event':
        res.writeHead(200, { 'Content-Type': 'text/event-stream' }).flushHeaders()
        stream = res
        server.emit('subscribed')
        break
      case `/session/${sessionId}/prompt_async`:
        req.resume()
        res.writeHead(status).end(() => posted.resolve())
        break
      default: res.writeHead(404).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  const edge = vi.fn()
  const serve = new OpencodeServeSession(port, { providerId: 'mimocode', command: 'unused', cwd: '.', env: {}, turnStartTimeoutMs, onTurnLifecycle: edge })
  try {
    const subscribed = once(server, 'subscribed')
    await serve.adopt(new TmuxBackend('fixture', 'opencode-serve', serve.url, process.pid, ''), sessionId)
    await subscribed
    await run(serve, posted.promise, (type, fields) => {
      stream.write(`data: ${JSON.stringify({ type, properties: { sessionID: sessionId, ...fields } })}\n\n`)
    }, edge, async () => {
      const again = once(server, 'subscribed')
      stream.end()
      await again
    })
  } finally {
    serve.detach()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

it.each([202, 204])('waits for start and completion after prompt_async admits with %s', status =>
  withServe(status, async (serve, posted, emit, edge) => {
    const start = serve.injectPrompt('synthetic prompt')
    void start.catch(() => {})
    await posted
    expect(edge).not.toHaveBeenCalled()
    emit('session.status', { status: { type: 'busy' } })
    const receipt = await start
    expect(edge.mock.calls).toEqual([[{ type: 'start' }]])
    expect(serve.isTurnInFlight()).toBe(true)
    emit('session.idle')
    await expect(receipt.completion).resolves.toBeUndefined()
    expect(edge.mock.calls).toEqual([[{ type: 'start' }], [{ type: 'stop' }]])
  }))

it.each([202, 204])('rejects %s admission that never starts a turn', status =>
  withServe(status, async (serve, _posted, _emit, edge) => {
    await expect(serve.injectPrompt('synthetic stalled prompt')).rejects.toThrow(/no turn started within 50ms/)
    expect(edge).not.toHaveBeenCalled()
  }, 50))

it('rejects unsuccessful HTTP admission without claiming a turn', () =>
  withServe(500, async (serve, _posted, _emit, edge) => {
    await expect(serve.injectPrompt('synthetic rejected prompt')).rejects.toThrow(/prompt_async returned 500/)
    expect(edge).not.toHaveBeenCalled()
  }))

it('subscribes again when a live server ends the event stream', () =>
  withServe(204, async (serve, posted, emit, _edge, endStream) => {
    await endStream()
    const start = serve.injectPrompt('synthetic prompt after the stream ended')
    void start.catch(() => {})
    await posted
    emit('session.status', { status: { type: 'busy' } })
    await expect(start).resolves.toBeDefined()
  }))
