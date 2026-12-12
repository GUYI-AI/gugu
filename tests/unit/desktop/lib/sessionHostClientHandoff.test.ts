import { expect, it, vi } from 'vitest'
import {
  createSessionHostClient,
  type SessionHostPipe,
  type SessionHostPipeOpener,
} from '../../../../apps/desktop/src/session/shared/lib/ipc/session-host-client'
import {
  decodeHostWsMessage,
  encodeHostWsMessage,
} from '../../../../apps/desktop/src/session/shared/lib/ipc/host-ws-protocol'

function controlledPipe(handlers: Parameters<SessionHostPipeOpener>[0]) {
  const ready = Promise.withResolvers<SessionHostPipe>()
  const send = vi.fn<SessionHostPipe['send']>()
  const close = vi.fn()
  return { handlers, ready, send, close, frames: () => send.mock.calls.map(([frame]) => decodeHostWsMessage(frame)) }
}

it('hands off an open host without showing a disconnect, and restores event subscriptions on the new pipe', async () => {
  const attempts: ReturnType<typeof controlledPipe>[] = []
  const open: SessionHostPipeOpener = handlers => {
    const attempt = controlledPipe(handlers)
    attempts.push(attempt)
    return attempt.ready.promise
  }
  const client = createSessionHostClient(open, { subscribeEvents: true })
  const received = vi.fn()
  const transitions = vi.fn()
  client.onStateChange(transitions)
  const unsubscribe = client.api.eventOn('updates', received)
  try {
    const first = attempts[0]!
    first.ready.resolve({ send: first.send, close: first.close })
    await client.connect()
    expect(first.frames()).toContainEqual({ t: 'sub', channel: 'updates' })

    const pending = client.api.invoke('task.read', 'task-fixture')
    const rejected = expect(pending).rejects.toMatchObject({ code: 'unreachable' })
    await vi.waitFor(() => expect(first.frames()).toContainEqual({
      t: 'invoke', id: 1, channel: 'task.read', args: ['task-fixture'],
    }))
    first.handlers.onClose('planned handoff', { handoff: true })
    await rejected
    expect(client.state()).toBe('switching')
    expect(attempts).toHaveLength(2)

    first.handlers.onFrame(encodeHostWsMessage({ t: 'event', channel: 'updates', data: 'obsolete' }))
    expect(received).not.toHaveBeenCalled()
    const second = attempts[1]!
    second.ready.resolve({ send: second.send, close: second.close })
    await client.connect()
    expect(transitions.mock.calls.flat()).toEqual(['connecting', 'open', 'switching', 'open'])
    expect(second.frames()).toContainEqual({ t: 'sub', channel: 'updates' })
    second.handlers.onFrame(encodeHostWsMessage({ t: 'event', channel: 'updates', data: 'current' }))
    expect(received).toHaveBeenCalledExactlyOnceWith('current')
    unsubscribe()
    expect(second.frames()).toContainEqual({ t: 'unsub', channel: 'updates' })
  } finally {
    client.close()
  }
})

it('keeps a version refusal until an advertised update permits automatic reconnect', async () => {
  let peer = 'old'
  const failure = Object.assign(new Error('controlled refusal'), { code: 'server_outdated' })
  const pipe = { send: vi.fn(), close: vi.fn() } satisfies SessionHostPipe
  const open = vi.fn<SessionHostPipeOpener>().mockRejectedValueOnce(failure).mockResolvedValueOnce(pipe)
  const client = createSessionHostClient(open, { peerVersion: () => peer })
  try {
    await expect(client.connect()).rejects.toMatchObject({ code: 'server_outdated' })
    expect(client.state()).toBe('closed')
    client.reconnectNow({ automatic: true })
    await expect(client.connect()).rejects.toMatchObject({ code: 'server_outdated' })
    expect(open).toHaveBeenCalledOnce()
    peer = 'updated'
    client.reconnectNow({ automatic: true })
    await client.connect()
    expect(open).toHaveBeenCalledTimes(2)
    expect(client.state()).toBe('open')
  } finally {
    client.close()
  }
})
