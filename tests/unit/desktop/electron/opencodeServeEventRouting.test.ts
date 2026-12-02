import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect, it, vi } from 'vitest'
import { OpencodeServeSession } from '../../../../apps/desktop/electron/sessionpage/opencode-serve-attach-transport'
import { TmuxBackend } from '../../../../apps/desktop/electron/sessionpage/tmux-backend'

it('routes an adopted session’s titles and wait edges from its own event stream', async () => {
  const onSessionTitle = vi.fn()
  const onTurnLifecycle = vi.fn()
  const received = Promise.withResolvers<void>()
  const frame = (type: string, properties: Record<string, unknown>) => `data: ${JSON.stringify({ type, properties })}\n\n`
  const server = createServer((request, response) => {
    if (request.url === '/global/health') {
      response.end()
    } else if (request.url === '/session/current') {
      response.setHeader('Content-Type', 'application/json').end(JSON.stringify({ id: 'current' }))
    } else if (request.url === '/event') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write('data: {\n\n')
      response.write(frame('session.updated', { info: { id: 'other', title: 'Other title' } }))
      response.write(frame('session.updated', { info: { id: 'current', title: 'Draft', titleSource: 'fallback' } }))
      response.write(frame('session.updated', { info: { id: 'current', title: 'New title' } }))
      response.write(frame('session.updated', { info: { id: 'current', title: 'New title' } }))
      response.write(frame('question.asked', { sessionID: 'other', id: 'other-question' }))
      response.write(frame('question.asked', { sessionID: 'current', id: 'current-question' }))
      response.write(frame('question.replied', { sessionID: 'current', requestID: 'current-question' }))
    } else {
      response.writeHead(404).end()
    }
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a loopback HTTP server')
  const session = new OpencodeServeSession(address.port, {
    providerId: 'opencode', command: '/unused', cwd: '/unused', env: {}, onSessionTitle,
    onTurnLifecycle: (edge) => {
      onTurnLifecycle(edge)
      if (edge.type === 'wait_resolved') received.resolve()
    },
  })
  try {
    const backend = new TmuxBackend('test-backend', 'opencode-serve', session.url, 0, '')
    await expect(session.adopt(backend, 'current')).resolves.toBe('current')
    await received.promise
    expect(onSessionTitle).toHaveBeenCalledExactlyOnceWith('New title')
    expect(onTurnLifecycle.mock.calls).toEqual([
      [{ type: 'wait', waitKind: 'question', waitId: 'current-question' }],
      [{ type: 'wait_resolved', waitId: 'current-question' }],
    ])
  } finally {
    session.detach()
    const closed = new Promise<void>(resolve => server.close(() => resolve()))
    server.closeAllConnections()
    await closed
  }
})
