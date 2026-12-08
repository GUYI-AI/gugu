// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// @@@connection-owner: the owner is state alone. It loads with no window, no platform and no supabase client behind it
// (this file runs in node and mocks nothing), and so does the read clock built on it.
import {
  _resetConnectionOwnerForTesting, afterWave, bindProbe, channelState, currentLink, forgetChannel, linkUp, noteChannel, noteForeground, noteReturn,
  noteHeartbeat, noteJoining, noteOs, noteRequest, noteSocket, onChannel, onLink,
} from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { createReadClock } from '../../../../apps/desktop/src/lib/connection/readClock'

describe('connection owner', () => {
  const probe = vi.fn()
  beforeEach(() => { _resetConnectionOwnerForTesting(); probe.mockClear(); bindProbe(probe) })

  it('loads without a window, and so does the read clock', () => {
    expect(typeof globalThis.window).toBe('undefined')
    expect(typeof createReadClock(() => {}).back).toBe('function')
  })

  // SPEC §2.2: the socket standing and the link are two facts. A socket that fell leaves the link unknown until a request
  // says: an HTTP answer (any status) is up, a failure in the network is down. The OS offline is down.
  it('derives the link from the OS, the socket and what requests said since the socket fell; says each change once', () => {
    const seen: string[] = []
    onLink((link) => seen.push(link))
    expect(currentLink()).toBe('up')
    noteSocket('close')
    expect(currentLink()).toBe('unknown')
    noteRequest('answered') // realtime is down, reads answer
    expect(linkUp()).toBe(true)
    noteSocket('close') // a reconnect attempt failing again keeps what requests said
    expect(currentLink()).toBe('up')
    noteRequest('failed')
    expect(currentLink()).toBe('down')
    noteOs(false)
    noteOs(true) // what failed before the OS came back says nothing now
    expect(currentLink()).toBe('unknown')
    noteSocket('open')
    noteRequest('failed') // a request failing while the socket stands is a read failure, not link-down
    expect(currentLink()).toBe('up')
    noteHeartbeat('timeout')
    expect(currentLink()).toBe('unknown')
    expect(seen).toEqual(['unknown', 'up', 'down', 'unknown', 'up', 'unknown'])
  })

  it('probes `back` on online, resume and a return, `focus` on a window focus; not on the first OS reading', () => {
    noteOs(true, { initial: true })
    expect(probe).not.toHaveBeenCalled()
    noteOs(true)
    noteForeground('resume')
    noteReturn()
    noteForeground('focus')
    expect(probe.mock.calls).toEqual([['back'], ['back'], ['back'], ['focus']])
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

  it('holds readers until every join of the socket\'s wave is answered: stood, refused or timed out', () => {
    for (const topic of ['user:me', 'chat:g1:head', 'chat:g2:head']) noteJoining(topic)
    const reads: string[] = []
    noteSocket('open')
    noteChannel('user:me', 'stood')
    afterWave(() => reads.push('user'))
    noteChannel('chat:g1:head', 'refused')
    afterWave(() => reads.push('g1'))
    expect(reads).toEqual([])
    noteChannel('chat:g2:head', 'timed-out')
    expect(reads).toEqual(['user', 'g1'])
    afterWave(() => reads.push('later')) // no wave waiting: at once
    expect(reads).toEqual(['user', 'g1', 'later'])
  })

  it('a fall does not answer the wave; a topic let go (or needing a new channel) is not waited for', () => {
    noteJoining('user:me'); noteJoining('chat:g1:head')
    const reads: string[] = []
    noteSocket('open')
    afterWave(() => reads.push('read'))
    noteChannel('user:me', 'fell')
    noteChannel('user:me', 'stood')
    expect(reads).toEqual([])
    forgetChannel('chat:g1:head')
    expect(reads).toEqual(['read'])
  })

  it('a socket with nothing to join answers at once; a wave cut by a close waits for the next open', () => {
    const reads: string[] = []
    noteSocket('open')
    afterWave(() => reads.push('none held'))
    noteJoining('user:me')
    noteSocket('close')
    noteSocket('open')
    afterWave(() => reads.push('after reopen'))
    noteSocket('close')
    noteSocket('open')
    noteChannel('user:me', 'stood')
    expect(reads).toEqual(['none held', 'after reopen'])
  })
})
