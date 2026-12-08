// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// @@@connection-owner: the owner is state alone. It loads with no window, no platform and no supabase client behind it
// (this file runs in node and mocks nothing), and so does the read clock built on it.
import {
  _resetConnectionOwnerForTesting, bindProbe, channelState, linkUp, noteChannel, noteForeground, noteHeartbeat, noteOs,
  noteSocket, onChannel, onLink,
} from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { createReadClock } from '../../../../apps/desktop/src/lib/connection/readClock'

describe('connection owner', () => {
  const probe = vi.fn()
  beforeEach(() => { _resetConnectionOwnerForTesting(); probe.mockClear(); bindProbe(probe) })

  it('loads without a window, and so does the read clock', () => {
    expect(typeof globalThis.window).toBe('undefined')
    expect(typeof createReadClock(() => {}).back).toBe('function')
  })

  it('is down while the OS is offline or the socket is closed, and says so once per change', () => {
    const seen: string[] = []
    onLink((link) => seen.push(link))
    expect(linkUp()).toBe(true)
    noteSocket('close')
    noteOs(false)
    expect(linkUp()).toBe(false)
    noteOs(true)
    expect(linkUp()).toBe(true) // `online` says up; the probe then checks the socket
    noteSocket('open')
    expect(linkUp()).toBe(true)
    noteHeartbeat('timeout')
    expect(linkUp()).toBe(false)
    noteSocket('open')
    expect(seen).toEqual(['down', 'up', 'down', 'up'])
  })

  it('probes on `online` and on foreground, not on the first OS reading', () => {
    noteOs(true, { initial: true })
    expect(probe).not.toHaveBeenCalled()
    noteOs(true)
    noteForeground()
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('keeps the join state of each topic; a socket closing fells every channel that stood on it', () => {
    const seen: string[] = []
    onChannel((topic, state) => seen.push(`${topic} ${state}`))
    noteChannel('user:me', 'stood')
    noteChannel('chat:g:head', 'refused')
    noteSocket('close')
    expect(channelState('user:me')).toBe('fell')
    expect(channelState('chat:g:head')).toBe('refused')
    expect(seen).toEqual(['user:me stood', 'chat:g:head refused', 'user:me fell'])
  })
})
