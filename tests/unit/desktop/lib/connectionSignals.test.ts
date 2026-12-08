// @vitest-environment jsdom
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
const foreground = vi.hoisted(() => ({ listener: null as (() => void) | null }))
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
    },
  },
}))
vi.mock('../../../../apps/desktop/src/platform', () => ({
  platform: { subscribeAppForeground: (listener: () => void) => { foreground.listener = listener; return () => undefined } },
}))
vi.mock('../../../../apps/desktop/src/lib/account/realtimeSessionManager', () => ({
  restartRealtimeSocket: restart.restartRealtimeSocket,
  realtimeTokenExpired: () => restart.expired,
}))

import { _resetConnectionOwnerForTesting, channelState, linkUp, noteChannel, onChannel, onLink } from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { installConnectionSignals } from '../../../../apps/desktop/src/lib/connection/connectionSignals'

const fire = (kind: 'open' | 'close') => realtime.stateChangeCallbacks[kind].forEach(([, callback]) => callback())
const setOnline = (online: boolean) => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
}

describe('connection signals', () => {
  beforeEach(() => {
    _resetConnectionOwnerForTesting()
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

  it('probes the socket when the link may be back: a heartbeat over an open one, a restart of a closed one', () => {
    linkUp()
    setOnline(true)
    expect(realtime.sendHeartbeat).toHaveBeenCalledTimes(1)
    realtime.connected = false
    foreground.listener?.()
    expect(restart.restartRealtimeSocket).toHaveBeenCalledTimes(1)
  })

  it('does not reopen a socket on an expired token, nor one nobody subscribed to', () => {
    linkUp()
    realtime.connected = false
    restart.expired = true
    setOnline(true)
    restart.expired = false
    realtime.channels = 0
    foreground.listener?.()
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
