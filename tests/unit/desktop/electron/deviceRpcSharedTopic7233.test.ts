// #7233 共用 topic `gugu:<dev>:rpc` 上只剩报到、ready、alive(apps/desktop/electron/device-rpc-responder.ts):
// 不报到直接问的(协议 9 以前的咕咕)当场回 client_outdated;库里中转来的 MessagePreview 照常收;每 60 s 一条 alive。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth'

const subs = vi.hoisted(() => ({ list: [] as { topic: string; onStatus: (status: string) => void }[] }))
vi.mock('../../../../apps/desktop/electron/realtime-channel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../apps/desktop/electron/realtime-channel')>()),
  subscribeAuthenticatedElectronRealtimeChannel: async (_client: unknown, channel: { topic: string }, options: { onStatus: (status: string) => void }) => {
    subs.list.push({ topic: channel.topic, onStatus: options.onStatus })
    return () => undefined
  },
}))

import { createPasswordCardKey, openPasswordCard } from '@gugu/core/shared/passwordCardCipher'
import { deviceRpcAskerLimitsFromEnv } from '../../../../apps/desktop/electron/device-rpc-askers'
import { createDesktopDeviceRpcSubscription } from '../../../../apps/desktop/electron/device-rpc-responder'

function fakeSupabase() {
  subs.list.length = 0
  const channels = new Map<string, { sent: unknown[]; events: string[]; listeners: { event: string; receive(payload: unknown): void }[] }>()
  const supabase = {
    realtime: { isConnected: () => true, connect: () => undefined, setAuth: () => undefined },
    removeChannel: () => undefined,
    channel: (topic: string) => {
      const record = channels.get(topic) ?? { sent: [], events: [], listeners: [] }
      channels.set(topic, record)
      const channel = {
        topic,
        state: 'joined',
        on: (_kind: string, filter: { event: string }, callback: (payload: unknown) => void) => {
          record.listeners.push({ event: filter.event, receive: callback })
          return channel
        },
        subscribe: () => channel,
        send: async (message: { event: string; payload: unknown }) => {
          record.events.push(message.event)
          record.sent.push(message.payload)
          return 'ok'
        },
      }
      return channel
    },
  }
  const emit = (topic: string, event: string, payload: unknown) => channels.get(topic)!.listeners.filter(listener => listener.event === event).forEach(listener => listener.receive({ type: 'broadcast', event, payload }))
  const say = (topic: string, payload: unknown) => emit(topic, 'broadcast', payload)
  return { supabase, channels, say, emit }
}

const SHARED = 'gugu:dev-1:rpc'
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

afterEach(() => vi.useRealTimers())

describe('共用 topic', () => {
  it('receives control hints on the one existing channel, even without a renderer', async () => {
    const { supabase, channels, emit } = fakeSupabase()
    const receive = vi.fn()
    const stop = await createDesktopDeviceRpcSubscription({ supabase: supabase as never, broadcastEvents: { 'files.upload': receive } })({ deviceId: 'dev-1' } as never)
    expect([...channels.keys()]).toEqual([SHARED])
    subs.list[0]!.onStatus('SUBSCRIBED')
    emit(SHARED, 'files.upload', { item_id: 'item', sha256: 'a'.repeat(64) })
    expect(receive).toHaveBeenCalledWith('dev-1', { type: 'broadcast', event: 'files.upload', payload: { item_id: 'item', sha256: 'a'.repeat(64) } })
    expect(channels.get(SHARED)!.sent).toEqual([])
    stop()
    emit(SHARED, 'files.upload', { item_id: 'late', sha256: 'b'.repeat(64) })
    expect(receive).toHaveBeenCalledTimes(1)
  })

  it('不报到直接问(协议 9 以前的咕咕):回 client_outdated,❌ 办', async () => {
    const { supabase, channels, say } = fakeSupabase()
    const handler = vi.fn(() => ({ result: 1 }))
    const subscribe = createDesktopDeviceRpcSubscription({
      supabase: supabase as never,
      warn: () => undefined,
      createHandlers: () => ({ handlers: { 'taskhost.call': handler }, dispose: () => undefined }),
    })
    await subscribe({ deviceId: 'dev-1' } as never)
    say(SHARED, { type: 'taskhost.call', request_id: 'r1', user_id: 'u1', payload: {} })
    await settle()
    expect(handler).not.toHaveBeenCalled()
    expect(channels.get(SHARED)!.sent).toEqual([expect.objectContaining({ type: 'taskhost.call:reply', request_id: 'r1', error: expect.objectContaining({ code: 'client_outdated' }) })])
  })

  it('库里中转来的 MessagePreview(taskpage.preview.*,#6357)照常在共用 topic 上收', async () => {
    const { supabase, say } = fakeSupabase()
    const handler = vi.fn(() => ({ result: { ok: true } }))
    const subscribe = createDesktopDeviceRpcSubscription({
      supabase: supabase as never,
      warn: () => undefined,
      createHandlers: () => ({ handlers: { 'taskpage.preview.subscribe': handler }, dispose: () => undefined }),
    })
    await subscribe({ deviceId: 'dev-1' } as never)
    say(SHARED, { type: 'taskpage.preview.subscribe', request_id: 'p1', user_id: 'viewer', payload: { chatId: 'c' } })
    await settle()
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('报到:订上那个发问端自己的 topic(gugu:<dev>:rpc:<asker>)', async () => {
    const { supabase, channels, say } = fakeSupabase()
    const subscribe = createDesktopDeviceRpcSubscription({ supabase: supabase as never, warn: () => undefined })
    await subscribe({ deviceId: 'dev-1' } as never)
    say(SHARED, { type: 'taskhost.attach', request_id: 'a1', user_id: 'u1', payload: { asker: 'askerAAAA1111', protocol: REMOTE_PROTOCOL_VERSION } })
    expect([...channels.keys()]).toEqual([SHARED, `${SHARED}:askerAAAA1111`])
  })

  it('每 60 s 在共用 topic 上发一条 alive(订阅方的看门狗靠它,#840);收摊后不再发', async () => {
    vi.useFakeTimers()
    const { supabase, channels } = fakeSupabase()
    const subscribe = createDesktopDeviceRpcSubscription({ supabase: supabase as never, warn: () => undefined })
    const stop = await subscribe({ deviceId: 'dev-1' } as never)
    subs.list[0]!.onStatus('SUBSCRIBED')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(channels.get(SHARED)!.sent).toEqual([{ type: 'taskhost.alive' }])
    stop()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(channels.get(SHARED)!.sent).toHaveLength(1)
  })
})

describe('Codex device sign-in private transport', () => {
  const endpoint = 'codex.device-sign-in'
  const reply = 'codex.device-sign-in.reply'
  const dev = 'dev-1'
  const peer = 'askerAAAA1111'
  const code = 'A1B2-C3D4'
  const url = 'https://auth.openai.com/codex/device'
  const req = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
  it('reuses the bound attempt, rejects other requesters, and sends clear when expiry ends it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const key = await createPasswordCardKey()
    const alternate = await createPasswordCardKey()
    const { supabase, channels, emit, say } = fakeSupabase()
    const run = vi.fn((_input: { challenge: (url: string, code: string) => void }) => new Promise<{ email: unknown }>(() => undefined))
    const ordinary = vi.fn(() => ({ result: 'uncached ordinary result' }))
    const stop = await createDesktopDeviceRpcSubscription({
      supabase: supabase as never,
      askerLimits: deviceRpcAskerLimitsFromEnv({ GUGU_SESSION_TEST_HOOKS: '1', GUGU_TEST_DEVICE_RPC_ASKER_IDLE_MS: '1200000' }),
      createHandlers: () => ({ handlers: { 'taskhost.call': ordinary }, dispose: () => undefined }),
      codexSignIn: { currentOwner: async () => 'fixture-owner', run },
    })({ deviceId: dev, ownerUserId: 'fixture-owner' })
    const attach = (asker: string) => {
      say(SHARED, { type: 'taskhost.attach', request_id: asker, user_id: 'fixture-owner', payload: { asker, protocol: REMOTE_PROTOCOL_VERSION } })
      const topic = `${SHARED}:${asker}`
      subs.list.find(entry => entry.topic === topic)!.onStatus('SUBSCRIBED')
      return topic
    }
    const arm = attach(peer), other = attach('askerBBBB2222')
    const armFrames = channels.get(arm)!.sent as { type: string; box?: string; phase?: string; clear?: boolean; attemptId?: string }[]
    const otherFrames = channels.get(other)!
    const start = (n: number, recipientKey = key.publicKey) => ({ type: 'start', requestId: req(n), recipientKey })
    const view = async (i: number) => {
      await vi.waitFor(() => expect(armFrames.filter(frame => frame.type === 'result').length).toBeGreaterThan(i))
      return await openPasswordCard(key, armFrames.filter(frame => frame.type === 'result')[i]!.box!) as
        { status: { attemptId: string; phase: string } }
    }
    try {
      emit(arm, endpoint, start(1))
      const { status: first } = await view(0)
      emit(arm, endpoint, start(2))
      expect((await view(1)).status.attemptId).toBe(first.attemptId)
      expect(run).toHaveBeenCalledOnce()
      run.mock.calls[0]![0].challenge(url, code)
      await vi.waitFor(() => expect(armFrames.some(frame => frame.type === 'challenge')).toBe(true))

      emit(arm, endpoint, start(3, alternate.publicKey))
      emit(other, endpoint, { requestId: req(4), type: 'status', attemptId: first.attemptId })
      emit(other, endpoint, { requestId: req(5), type: 'cancel', attemptId: first.attemptId })
      await vi.advanceTimersByTimeAsync(20)
      expect(armFrames.filter(frame => frame.type === 'result')).toHaveLength(2)
      expect(otherFrames.events).not.toContain(reply)

      // Sharing the id with an ordinary request must reach that handler, not replay a sign-in result.
      say(arm, { type: 'taskhost.call', request_id: req(1), user_id: 'fixture-owner', payload: {} })
      await vi.waitFor(() => expect(ordinary).toHaveBeenCalledOnce())
      await vi.waitFor(() => expect(armFrames).toContainEqual(expect.objectContaining({ type: 'taskhost.call:reply', request_id: req(1), result: 'uncached ordinary result' })))

      await vi.advanceTimersByTimeAsync(15 * 60_000)
      expect(armFrames).toContainEqual({ type: 'phase', attemptId: first.attemptId, clear: true, phase: 'expired', expiresAt: expect.any(Number) })
      emit(arm, endpoint, { requestId: req(6), type: 'status', attemptId: first.attemptId })
      expect((await view(2)).status.phase).toBe('expired')
      emit(arm, endpoint, start(7))
      const { status: next } = await view(3)
      expect(next.attemptId).not.toBe(first.attemptId)
      emit(arm, endpoint, { requestId: req(8), type: 'cancel', attemptId: first.attemptId })
      await vi.advanceTimersByTimeAsync(20)
      expect(armFrames.filter(frame => frame.type === 'result')).toHaveLength(4)
    } finally {
      stop()
      key.privateKey.fill(0)
      alternate.privateKey.fill(0)
    }
  })

  it('never places the display in ordinary replies and refuses a changed owner or disconnected subscription', async () => {
    const keys = await createPasswordCardKey()
    const { supabase, channels, emit, say } = fakeSupabase()
    const completion = Promise.withResolvers<{ email: unknown }>()
    let show: ((url: unknown, code: unknown) => void) | undefined
    let authority = 'owner-1'
    const run = vi.fn((input: { challenge: typeof show }) => {
      show = input.challenge
      return completion.promise
    })
    const warn = vi.fn()
    const ordinaryHandler = vi.fn(() => ({ result: 'ordinary' }))
    const stop = await createDesktopDeviceRpcSubscription({
      supabase: supabase as never,
      warn,
      createHandlers: () => ({ handlers: { [endpoint]: ordinaryHandler }, dispose: () => undefined }),
      codexSignIn: { currentOwner: async () => authority, run },
    })({ deviceId: dev, ownerUserId: 'owner-1' })
    const topic = `${SHARED}:${peer}`
    const start = { requestId: req(1), type: 'start', recipientKey: keys.publicKey }
    try {
      say(SHARED, { type: 'taskhost.attach', request_id: 'a', user_id: 'owner-1', payload: { asker: peer, protocol: REMOTE_PROTOCOL_VERSION } })
      await settle()
      const talk = channels.get(topic)!
      // The host's subscribed marker alone must not admit a disconnected socket or the shared topic.
      emit(SHARED, endpoint, start)
      emit(topic, endpoint, start)
      await settle()
      expect(run).not.toHaveBeenCalled()
      subs.list[1]!.onStatus('SUBSCRIBED')
      authority = 'owner-2'
      emit(topic, endpoint, start)
      await settle()
      expect(run).not.toHaveBeenCalled()
      authority = 'owner-1'
      emit(topic, endpoint, start)
      await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
      show!(url, code)
      await vi.waitFor(() => expect(talk.sent).toContainEqual(expect.objectContaining({ type: 'challenge', box: expect.any(String) })))
      const i = talk.sent.findIndex(frame => (frame as { type?: string }).type === 'challenge')
      expect(talk.events[i]).toBe(reply)
      const opened = await openPasswordCard(keys, (talk.sent[i] as { box: string }).box)
      expect(opened).toEqual(expect.objectContaining({ verificationUrl: url, userCode: code }))
      expect(JSON.stringify(talk.sent)).not.toContain(code)
      expect(JSON.stringify(talk.sent)).not.toContain(url)
      expect(ordinaryHandler).not.toHaveBeenCalled()
      completion.reject(new Error('synthetic raw provider fault'))
      await vi.waitFor(() => expect(talk.sent).toContainEqual(expect.objectContaining({ type: 'phase', clear: true })))
      expect(JSON.stringify(talk.sent)).not.toContain('synthetic raw provider fault')
      expect(warn).not.toHaveBeenCalled()
    } finally {
      keys.privateKey.fill(0)
      stop()
    }
  })
})
