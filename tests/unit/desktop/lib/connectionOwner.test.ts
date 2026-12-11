// @vitest-environment node
import { noteJoining, resetConnectionOwner } from '../../../support/connectionOwner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// @@@connection-owner: the owner is state alone. It loads with no window, no platform and no supabase client behind it
// (this file runs in node and mocks nothing), and so does the read clock built on it.
import {
  bindProbe, channelState, currentLink, forgetChannel, linkUp, noteChannel, noteForeground, noteReturn,
  noteOs, noteRequest, noteSocket, onBack, onChannel, onLink, onWave,
} from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { createReadClock } from '../../../../apps/desktop/src/lib/connection/readClock'

describe('connection owner', () => {
  const probe = vi.fn()
  beforeEach(() => { resetConnectionOwner(); probe.mockClear(); bindProbe(probe) })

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
    noteSocket('close')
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

  // @@@back: one place says the app came back. Focus is not coming back; offline, nothing is said.
  it('says `back` on online, resume and a return, never on focus or the first OS reading, and not while the link is down', () => {
    const backs: string[] = []
    onBack(() => backs.push(currentLink()))
    noteOs(true, { initial: true })
    noteForeground('focus')
    expect(backs).toEqual([])
    noteForeground('resume')
    noteReturn()
    noteOs(true)
    expect(backs).toEqual(['up', 'up', 'up'])
    noteSocket('close')
    noteRequest('failed') // the link is down: a return reads nothing
    noteReturn()
    noteForeground('resume')
    expect(backs).toHaveLength(3)
    noteOs(false)
    noteReturn()
    expect(backs).toHaveLength(3)
    noteOs(true) // the OS online again: the link is unknown, not down, so the reads that find it go
    expect(backs).toEqual(['up', 'up', 'up', 'unknown'])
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

  it('says a wave is answered once every join of the socket\'s wave is: stood, refused or timed out', () => {
    for (const topic of ['user:me', 'chat:g1:head', 'chat:g2:head']) noteJoining(topic)
    let waves = 0
    onWave(() => { waves += 1 })
    noteSocket('open')
    noteChannel('user:me', 'stood')
    noteChannel('chat:g1:head', 'refused')
    expect(waves).toBe(0)
    noteChannel('chat:g2:head', 'timed-out')
    expect(waves).toBe(1)
    noteChannel('chat:g3:head', 'stood') // an answer for a topic no wave holds
    expect(waves).toBe(1)
  })

  // @@@wave: a join that goes out while the socket stands is a wave too — of one, or part of the wave not yet answered.
  it('a channel joined, or fallen and rejoined, while the socket stands is a wave of one; one joined during a wave joins it', () => {
    const waves: string[][] = []
    onWave((topics) => { waves.push([...topics].sort()) })
    noteJoining('user:me')
    noteSocket('open')
    noteChannel('user:me', 'stood')
    expect(waves).toEqual([['user:me']])
    noteJoining('chat:g1:head') // a group new to my list
    noteJoining('chat:c1') // a conversation opened before the group's join is answered: the same wave
    noteChannel('chat:g1:head', 'stood')
    expect(waves).toHaveLength(1)
    noteChannel('chat:c1', 'stood')
    expect(waves.at(-1)).toEqual(['chat:c1', 'chat:g1:head'])
    noteChannel('chat:g1:head', 'fell') // the server dropped this one channel; the socket stands and Phoenix rejoins it
    expect(waves).toHaveLength(2)
    noteChannel('chat:g1:head', 'stood')
    expect(waves.at(-1)).toEqual(['chat:g1:head'])
    noteSocket('close') // a close fells every channel: no wave of one each, the open's wave holds them all
    noteSocket('open')
    noteChannel('user:me', 'stood'); noteChannel('chat:g1:head', 'stood')
    expect(waves).toHaveLength(3)
    noteChannel('chat:c1', 'stood')
    expect(waves.at(-1)).toEqual(['chat:c1', 'chat:g1:head', 'user:me'])
  })

  it('a fall does not answer the wave; a topic let go (or needing a new channel) is not waited for', () => {
    noteJoining('user:me'); noteJoining('chat:g1:head')
    let waves = 0
    onWave(() => { waves += 1 })
    noteSocket('open')
    noteChannel('user:me', 'fell')
    noteChannel('user:me', 'stood')
    expect(waves).toBe(0)
    forgetChannel('chat:g1:head')
    expect(waves).toBe(1)
  })

  it('a socket with nothing to join answers at once; a wave cut by a close waits for the next open', () => {
    let waves = 0
    onWave(() => { waves += 1 })
    noteSocket('open')
    expect(waves).toBe(1)
    noteJoining('user:me')
    noteSocket('close')
    noteSocket('open')
    noteSocket('close')
    noteSocket('open')
    expect(waves).toBe(1)
    noteChannel('user:me', 'stood')
    expect(waves).toBe(2)
  })
})
