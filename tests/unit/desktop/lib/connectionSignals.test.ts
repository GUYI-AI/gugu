// @vitest-environment jsdom
import { resetConnectionOwner } from '../../../support/connectionOwner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// @@@connection-signals: the raw signals (OS online/offline, socket open/close, heartbeat, foreground) reach the owner
// through one installer, and the owner's probe is this document's socket.
const realtime = vi.hoisted(() => ({
  stateChangeCallbacks: { open: [] as [string, () => void][], close: [] as [string, () => void][], error: [], message: [] },
  heartbeat: null as ((status: string) => void) | null,
  connected: true,
  connecting: false,
  channels: 1,
  sendHeartbeat: vi.fn(async () => undefined),
}))
const foreground = vi.hoisted(() => ({ listener: null as ((why: 'focus' | 'resume') => void) | null }))
const restart = vi.hoisted(() => ({ restartRealtimeSocket: vi.fn(), expired: false }))

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  dataClient: {
    realtime: {
      stateChangeCallbacks: realtime.stateChangeCallbacks,
      onHeartbeat: (callback: (status: string) => void) => { realtime.heartbeat = callback },
      isConnected: () => realtime.connected,
      isConnecting: () => realtime.connecting,
      getChannels: () => Array.from({ length: realtime.channels }),
      sendHeartbeat: realtime.sendHeartbeat,
      sendBuffer: [],
    },
  },
}))
vi.mock('../../../../apps/desktop/src/platform', () => ({
  platform: { subscribeAppForeground: (listener: (why: 'focus' | 'resume') => void) => { foreground.listener = listener; return () => undefined }, subscribeHostCloudAnswers: () => () => undefined },
}))
vi.mock('../../../../apps/desktop/src/lib/account/realtimeSessionManager', () => ({
  restartRealtimeSocket: restart.restartRealtimeSocket,
  realtimeTokenExpired: () => restart.expired,
  wantFreshRealtimeToken: () => undefined,
  gateRealtimeConnect: () => undefined,
  ensureRealtimeAuth: async () => undefined,
  onRealtimeAuthPushed: () => () => undefined,
}))

import { channelState, linkUp, noteChannel, noteReturn, onChannel, onLink } from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { installConnectionSignals } from '../../../../apps/desktop/src/lib/connection/connectionSignals'

const fire = (kind: 'open' | 'close') => realtime.stateChangeCallbacks[kind].forEach(([, callback]) => callback())
const setOnline = (online: boolean) => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
}

describe('connection signals', () => {
  beforeEach(() => {
    resetConnectionOwner()
    installConnectionSignals()
    realtime.connected = true; realtime.connecting = false; realtime.channels = 1
    realtime.sendHeartbeat.mockClear(); restart.restartRealtimeSocket.mockClear(); restart.expired = false
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
  })

  it('feeds the OS and the socket to the owner: offline is down, a fallen socket is unknown until a request says', () => {
    const seen: string[] = []
    onLink((link) => seen.push(link))
    expect(linkUp()).toBe(true)
    fire('close')
    setOnline(false)
    expect(linkUp()).toBe(false)
    setOnline(true) // the socket has not stood since: unknown; the probe then reconnects it
    fire('open')
    expect(linkUp()).toBe(true)
    realtime.heartbeat?.('timeout')
    expect(linkUp()).toBe(false)
    fire('open')
    expect(seen).toEqual(['unknown', 'down', 'unknown', 'up', 'unknown', 'up'])
  })

  it('on `online` heartbeats an open socket and reconnects a closed one at once; on a window focus only heartbeats', () => {
    linkUp()
    setOnline(true)
    expect(realtime.sendHeartbeat).toHaveBeenCalledTimes(1)
    realtime.connected = false
    foreground.listener?.('focus')
    expect(restart.restartRealtimeSocket).not.toHaveBeenCalled() // a closed socket keeps its clock
    setOnline(true)
    expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(1)
  })

  // @@@socket-clock: SPEC §2.3, one retry clock. Before, the library reconnected on its own 1/2/5/10 s, then every 10 s
  // (24 attempts in a 182 s cut); now 1/2/5/10 s, nothing while the OS says offline, and the OS coming back starts over.
  it('reconnects a closed socket on the one clock, waits while the OS says offline, starts over when it is back', () => {
    vi.useFakeTimers()
    try {
      fire('open') // a clock from an earlier case is answered
      realtime.connected = false
      const closes = () => { fire('close') } // every failed attempt closes again
      restart.restartRealtimeSocket.mockImplementation(closes)
      fire('close')
      vi.advanceTimersByTime(1_000 + 2_000 + 5_000 + 10_000 + 10_000 + 10_000)
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(6)
      vi.advanceTimersByTime(120_000)
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(18) // 158 s cut: the clock's steps stop at 10 s
      restart.restartRealtimeSocket.mockClear()

      setOnline(false)
      vi.advanceTimersByTime(300_000)
      expect(restart.restartRealtimeSocket).not.toHaveBeenCalled()
      restart.restartRealtimeSocket.mockImplementation(() => { realtime.connected = true; fire('open') })
      setOnline(true)
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(300_000)
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(1)
    } finally {
      restart.restartRealtimeSocket.mockReset()
      vi.useRealTimers()
    }
  })

  // T22: back from sleep, or back in the app, the socket must not wait out its clock (up to 10 s).
  it('with the clock at its longest step, a resume or a return reconnects at once; a focus does not; offline nothing', () => {
    vi.useFakeTimers()
    try {
      fire('open')
      realtime.connected = false
      restart.restartRealtimeSocket.mockImplementation(() => { fire('close') })
      fire('close')
      vi.advanceTimersByTime(1_000 + 2_000 + 5_000 + 10_000 + 1_000) // four failed: the next try is 10 s away
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(4)
      foreground.listener?.('focus')
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(4)
      foreground.listener?.('resume')
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(5)
      vi.advanceTimersByTime(999)
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(5)
      vi.advanceTimersByTime(1) // started over: the next try is 1 s after the reconnect, not 10 s
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(6)
      noteReturn()
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(7)
      setOnline(false)
      foreground.listener?.('resume')
      noteReturn()
      expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(7)
    } finally {
      restart.restartRealtimeSocket.mockReset()
      vi.useRealTimers()
    }
  })

  it('does not reopen a socket on an expired token, nor one nobody subscribed to', () => {
    linkUp()
    realtime.connected = false
    restart.expired = true
    setOnline(true)
    restart.expired = false
    realtime.channels = 0
    foreground.listener?.('focus')
    expect(restart.restartRealtimeSocket).not.toHaveBeenCalled()
    expect(realtime.sendHeartbeat).not.toHaveBeenCalled()
  })

  it('keeps the join state of each topic; a socket closing fells every channel that stood on it', () => {
    linkUp()
    const seen: string[] = []
    onChannel((topic, state) => seen.push(`${topic} ${state}`))
    noteChannel('user:me', 'stood')
    noteChannel('chat:g:head', 'refused')
    fire('close')
    expect(channelState('user:me')).toBe('fell')
    expect(channelState('chat:g:head')).toBe('refused')
    expect(seen).toEqual(['user:me stood', 'chat:g:head refused', 'user:me fell'])
  })
})
