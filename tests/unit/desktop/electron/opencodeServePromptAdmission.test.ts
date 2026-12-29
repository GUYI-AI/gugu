import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { expect, it, vi } from 'vitest'
import { OpencodeServeSession } from '../../../../apps/desktop/electron/sessionpage/opencode-serve-attach-transport'
import { TmuxBackend } from '../../../../apps/desktop/electron/sessionpage/tmux-backend'

const sessionId = 'ses_fixture'

async function withServe(status: number | Promise<number>, run: (serve: OpencodeServeSession, posted: Promise<void>,
  emit: (type: string, fields?: object) => void, edge: ReturnType<typeof vi.fn>, dropStream: (how?: 'end' | 'destroy', nextStatus?: number) => Promise<void>, askedStatus: () => Promise<ServerResponse>,
  subscriptions: () => number) => Promise<void>, turnStartTimeoutMs?: number, promptModel?: string) {
  let stream: ServerResponse
  let eventStatus = 200
  let subscriptions = 0
  const posted = Promise.withResolvers<void>()
  const server = createServer((req, res) => {
    switch (req.url) {
      case '/global/health': res.end(); break
      case `/session/${sessionId}`: res.end(JSON.stringify({ id: sessionId, agent: 'build' })); break
      case '/event':
        subscriptions += 1
        res.writeHead(eventStatus, { 'Content-Type': 'text/event-stream' }).flushHeaders()
        if (eventStatus !== 200) res.end()
        stream = res
        server.emit('subscribed')
        break
      case '/session/status': server.emit('status', res); break
      case `/session/${sessionId}/prompt_async`:
        req.resume()
        void Promise.resolve(status).then(code => res.writeHead(code).end(() => posted.resolve()))
        break
      default: res.writeHead(404).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  const edge = vi.fn()
  const serve = new OpencodeServeSession(port, { providerId: 'mimocode', command: 'unused', cwd: '.', env: {}, turnStartTimeoutMs, onTurnLifecycle: edge, promptModel })
  try {
    const subscribed = once(server, 'subscribed')
    await serve.adopt(new TmuxBackend('fixture', 'opencode-serve', serve.url, process.pid, ''), sessionId)
    await subscribed
    await run(serve, posted.promise, (type, fields) => {
      stream.write(`data: ${JSON.stringify({ type, properties: { sessionID: sessionId, ...fields } })}\n\n`)
    }, edge, async (how = 'end', nextStatus = 200) => {
      eventStatus = nextStatus
      const again = once(server, 'subscribed')
      stream[how]()
      await again
    }, async () => (await once(server, 'status'))[0] as ServerResponse, () => subscriptions)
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

it('sends the model of the config with each prompt, its provider id ending at the first slash', () =>
  withServe(204, async (serve) => {
    const post = vi.spyOn(serve as unknown as { postJson(path: string, body: unknown): Promise<number> }, 'postJson')
    await serve.injectPrompt('synthetic prompt on a model').catch(() => {})
    expect(post.mock.calls[0]![1]).toMatchObject({ model: { providerID: 'router', modelID: 'vendor/model' } })
  }, 50, 'router/vendor/model'))

it('rejects unsuccessful HTTP admission without claiming a turn', () =>
  withServe(500, async (serve, _posted, _emit, edge) => {
    await expect(serve.injectPrompt('synthetic rejected prompt')).rejects.toThrow(/prompt_async returned 500/)
    expect(edge).not.toHaveBeenCalled()
  }))

it.each(['end', 'destroy'] as const)('subscribes again after the event stream of a live server is lost (%s)', how =>
  withServe(204, async (serve, posted, emit, _edge, dropStream) => {
    await dropStream(how)
    const start = serve.injectPrompt('synthetic prompt after the stream was lost')
    void start.catch(() => {})
    await posted
    emit('session.status', { status: { type: 'busy' } })
    await expect(start).resolves.toBeDefined()
  }), 5_000)

it.each([503, 404, 401])('does not ask again when the server refuses the new subscription with %s', status =>
  withServe(204, async (_serve, _posted, _emit, _edge, dropStream, _askedStatus, subscriptions) => {
    await dropStream('end', status)
    // Loopback: a resubscribe without delay would have arrived many times over by now.
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(subscriptions()).toBe(2)
  }), 5_000)

/** A running turn whose stream is lost; returns once the new subscription has asked whether it still runs. */
async function lostWhileRunning(serve: OpencodeServeSession, posted: Promise<void>,
  emit: (type: string, fields?: object) => void, dropStream: () => Promise<void>, askedStatus: () => Promise<ServerResponse>) {
  const start = serve.injectPrompt('synthetic long prompt')
  void start.catch(() => {})
  await posted
  emit('session.status', { status: { type: 'busy' } })
  const receipt = await start
  await dropStream()
  const settle = vi.spyOn(serve as unknown as { settleMissedIdle(): Promise<void> }, 'settleMissedIdle')
  const asked = askedStatus()
  emit('server.connected')
  const answer = await asked
  return { receipt, answer, settled: () => settle.mock.results[0]!.value as Promise<void> }
}

it('settles a turn whose end was lost once the server no longer reports it', () =>
  withServe(204, async (serve, posted, emit, edge, dropStream, askedStatus) => {
    const { receipt, answer } = await lostWhileRunning(serve, posted, emit, dropStream, askedStatus)
    answer.end('{}')
    await expect(receipt.completion).resolves.toBeUndefined()
    expect(serve.isTurnInFlight()).toBe(false)
    expect(edge.mock.calls).toEqual([[{ type: 'start' }], [{ type: 'stop' }]])
  }), 5_000)

it('keeps a turn the server still reports busy', () =>
  withServe(204, async (serve, posted, emit, _edge, dropStream, askedStatus) => {
    const { answer, settled } = await lostWhileRunning(serve, posted, emit, dropStream, askedStatus)
    answer.end(JSON.stringify({ [sessionId]: { type: 'busy' } }))
    await settled()
    expect(serve.isTurnInFlight()).toBe(true)
  }), 5_000)

it.each(['a chat message', 'typing in the terminal'])('does not settle a turn %s began while the status was being read', from =>
  withServe(204, async (serve, posted, emit, edge, dropStream, askedStatus) => {
    const { answer, settled } = await lostWhileRunning(serve, posted, emit, dropStream, askedStatus)
    let next: Awaited<ReturnType<OpencodeServeSession['injectPrompt']>> | undefined
    // A chat message is admitted before the server reports it busy; a terminal turn shows only as a busy frame.
    if (from === 'a chat message') next = await serve.injectPrompt('synthetic next prompt')
    else {
      const markBusy = vi.spyOn(serve as unknown as { markBusy(): void }, 'markBusy')
      emit('session.status', { status: { type: 'busy' } })
      await vi.waitFor(() => expect(markBusy).toHaveBeenCalled())
    }
    const completed = vi.fn()
    void next?.completion.then(completed, completed)
    answer.end('{}')
    await settled()
    expect(serve.isTurnInFlight()).toBe(true)
    expect(completed).not.toHaveBeenCalled()
    expect(edge.mock.calls).toEqual([[{ type: 'start' }]])
  }), 5_000)

it.each(['before', 'after'])('does not settle a message from a status read made %s its POST and ahead of its busy frame', side =>
  withServe(204, async (serve, posted, emit, _edge, dropStream, askedStatus) => {
    // The last turn's end was lost, so the busy fact is stale when the next message is handed over.
    const first = serve.injectPrompt('synthetic lost prompt')
    void first.catch(() => {})
    await posted
    emit('session.status', { status: { type: 'busy' } })
    await first
    await dropStream()
    const inner = serve as unknown as { readCurrentSessionAgent(): Promise<string>; consumeFrame(frame: string): void; settleMissedIdle(): Promise<void> }
    const agent = Promise.withResolvers<string>()
    if (side === 'before') vi.spyOn(inner, 'readCurrentSessionAgent').mockReturnValueOnce(agent.promise)
    const next = serve.injectPrompt('synthetic next prompt')
    void next.catch(() => {})
    if (side === 'after') await next
    const consumed = vi.spyOn(inner, 'consumeFrame')
    const settle = vi.spyOn(inner, 'settleMissedIdle')
    const asked = askedStatus()
    emit('server.connected')
    await vi.waitFor(() => expect(consumed).toHaveBeenCalled())
    agent.resolve('build')
    const { completion } = await next
    const completed = vi.fn()
    void completion.then(completed, completed)
    // The server has not marked it busy yet, so any read that was made answers idle.
    if (settle.mock.calls.length > 0) {
      (await asked).end('{}')
      await settle.mock.results[0]!.value
    }
    expect(completed).not.toHaveBeenCalled()
    emit('session.status', { status: { type: 'busy' } })
    emit('session.idle')
    await expect(completion).resolves.toBeUndefined()
  }), 5_000)

it.each([204, 500])('asks whether the turn still runs when the stream is lost after a follow-up POST answered %s', status =>
  withServe(status, async (serve, _posted, emit, edge, dropStream, askedStatus) => {
    emit('session.status', { status: { type: 'busy' } })
    await vi.waitFor(() => expect(serve.isTurnInFlight()).toBe(true))
    // A follow-up to a running turn gets no busy frame of its own before the engine's next step.
    await serve.injectPrompt('synthetic follow-up').catch(() => {})
    await dropStream()
    const asked = askedStatus()
    emit('server.connected')
    ;(await asked).end('{}')
    await vi.waitFor(() => expect(serve.isTurnInFlight()).toBe(false))
    expect(edge.mock.calls).toEqual([[{ type: 'start' }], [{ type: 'stop' }]])
  }), 5_000)

it('leaves a message whose POST is still unanswered when the stream is lost for its own busy frame', () => {
  const admission = Promise.withResolvers<number>()
  return withServe(admission.promise, async (serve, _posted, emit, _edge, dropStream, askedStatus) => {
    emit('session.status', { status: { type: 'busy' } })
    await vi.waitFor(() => expect(serve.isTurnInFlight()).toBe(true))
    const inner = serve as unknown as { postJson(): Promise<number>; consumeFrame(frame: string): void; settleMissedIdle(): Promise<void> }
    const post = vi.spyOn(inner, 'postJson')
    const next = serve.injectPrompt('synthetic follow-up')
    void next.catch(() => {})
    await vi.waitFor(() => expect(post).toHaveBeenCalled())
    await dropStream()
    const consumed = vi.spyOn(inner, 'consumeFrame')
    const settle = vi.spyOn(inner, 'settleMissedIdle')
    const asked = askedStatus()
    emit('server.connected')
    await vi.waitFor(() => expect(consumed).toHaveBeenCalled())
    // The server has not started on the message yet, so any read that was made answers idle.
    if (settle.mock.calls.length > 0) {
      (await asked).end('{}')
      await settle.mock.results[0]!.value
    }
    admission.resolve(204)
    const { completion } = await next
    emit('session.status', { status: { type: 'busy' } })
    emit('session.error', { error: { name: 'UnknownError', data: { message: 'synthetic model failure' } } })
    await expect(completion).rejects.toThrow(/synthetic model failure/)
  })
}, 5_000)
