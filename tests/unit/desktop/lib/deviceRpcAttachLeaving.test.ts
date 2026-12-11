import { describe, expect, it, vi } from 'vitest'
import { openAttachedDeviceRpcPipe, type JoinDeviceTopic } from '../../../../packages/core/src/cloud/deviceRpcAttach'

// The main process's channel object stays in realtime-js until its leave is answered; a join of the same name meanwhile
// gets that dying object back. After the host restarts (ready) or leaves (detached), the asker's own topic is left at
// once and the next question waits for the leave before it joins a new one.
describe('a device topic still being left', () => {
  it.each(['taskhost.ready', 'taskhost.detached'])('%s: the next question joins again only after the leave is done', async (type) => {
    const joined: string[] = [], hear = new Map<string, (payload: unknown) => void>(), leaves: (() => void)[] = []
    const join: JoinDeviceTopic = async (topic, handlers) => {
      joined.push(topic)
      hear.set(topic, handlers.onMessage)
      return {
        send: async (message) => {
          const { payload } = message as { payload: { type: string; request_id: string } }
          if (payload.type !== 'taskhost.attach') return
          queueMicrotask(() => hear.get(topic)?.({ payload: { type: 'taskhost.attach:reply', request_id: payload.request_id, result: { attached: true, protocol: 999 } } }))
        },
        close: () => new Promise<void>((done) => { leaves.push(done) }),
      }
    }
    const pipe = await openAttachedDeviceRpcPipe({ deviceId: 'box', asker: 'asker-12345678', userId: async () => 'me', join, onMessage: vi.fn(), onClosed: vi.fn() })
    const question = { payload: { type: 'taskpage.sessions.list', request_id: 'r1', user_id: 'me', payload: {} } }
    await pipe.send(question)
    const [shared, mine] = joined
    expect(joined).toHaveLength(2)
    hear.get(type === 'taskhost.ready' ? shared! : mine!)!({ payload: { type } })
    const next = pipe.send(question)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(joined).toHaveLength(2)
    leaves.splice(0).forEach(done => done())
    await next
    expect(joined).toEqual([shared, mine, mine])
    pipe.close()
    leaves.forEach(done => done())
  })
})
