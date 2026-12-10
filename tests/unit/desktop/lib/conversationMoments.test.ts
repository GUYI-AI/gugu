// @vitest-environment node
// The open conversation reads at the list's two moments, through the real connection owner (@@@back, @@@wave).
import { noteJoining, resetConnectionOwner } from '../../../support/connectionOwner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const { attachConversationChannel, LIST_MOMENTS } = await import('../../../../apps/desktop/src/lib/conversationChannel')
const { noteChannel, noteSocket } = await import('../../../../apps/desktop/src/lib/connection/connectionOwner')

const ROOM = { roster: 1, settings: 1, tasks: 1, announcements: 0 }
const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const topics = { subscribe: (topic: string, event: string) => `${topic}#${event}`, unsubscribe: () => undefined }

/** A conversation on screen whose channel the registry joins as it does: noted joining, answered by the server later. */
function open(chatId: string) {
  const ports = {
    open: vi.fn(async () => ({ ev: 5, room: ROOM })), land: vi.fn(async () => undefined),
    eventsSince: vi.fn(async () => ({ events: [], truncated: false })), read: vi.fn(), room: vi.fn(), failed: vi.fn(),
    ...LIST_MOMENTS,
  }
  const channel = attachConversationChannel(chatId, 'me', topics, ports)
  noteJoining(`chat:${chatId}`)
  const reads = () => ports.open.mock.calls.length + ports.eventsSince.mock.calls.length
  return { ports, reads, stop: channel.stop }
}
const LIST = [...Array.from({ length: 300 }, (_, i) => `chat:g-${i}:head`), 'user:me']

describe('an open conversation at the list\'s two moments', () => {
  beforeEach(() => { resetConnectionOwner() })

  it('opened during a large wave: read at once, and once more when the wave holding its channel is answered', async () => {
    for (const topic of LIST) noteJoining(topic) // a reconnect's joins going out, none answered yet
    const a = open('c-1')
    await settle()
    expect(a.ports.open).toHaveBeenCalledTimes(1) // at once: not behind 301 joins
    for (const topic of LIST) noteChannel(topic, 'stood')
    await settle()
    expect(a.reads()).toBe(1)
    noteChannel('chat:c-1', 'stood')
    await settle()
    expect(a.ports.eventsSince).toHaveBeenCalledTimes(1) // what came between
    expect(a.reads()).toBe(2)
    a.stop()
  })

  it('a reconnect: one read on coming back, one after the wave holding its channel; a wave without it reads nothing', async () => {
    const a = open('c-1')
    noteChannel('chat:c-1', 'stood')
    await settle()
    expect(a.reads()).toBe(2) // opened, then its wave
    for (const topic of LIST) noteJoining(topic)
    noteSocket('close')
    noteSocket('open') // the link up again: back, and every held channel joins one wave
    await settle()
    expect(a.reads()).toBe(3) // beside the joins
    for (const topic of LIST) noteChannel(topic, 'stood')
    await settle()
    expect(a.reads()).toBe(3) // its own join not answered yet: the wave is not
    noteChannel('chat:c-1', 'stood')
    await settle()
    expect(a.reads()).toBe(4) // after the wave: what came between
    // A wave of other channels only (a group's head kicked and rejoined): not this conversation's.
    noteChannel('chat:g-7:head', 'fell')
    noteChannel('chat:g-7:head', 'stood')
    await settle()
    expect(a.reads()).toBe(4)
    a.stop()
  })

  it('a second conversation opened on a standing socket reads itself, not the first; a kicked channel catches up alone', async () => {
    const a = open('c-1')
    noteChannel('chat:c-1', 'stood')
    await settle()
    const b = open('c-2')
    noteChannel('chat:c-2', 'stood')
    await settle()
    expect(b.reads()).toBe(2)
    expect(a.reads()).toBe(2)
    // Its own channel kicked and rejoined while the socket stands: a wave of one, so it catches up.
    noteChannel('chat:c-2', 'fell')
    noteChannel('chat:c-2', 'stood')
    await settle()
    expect(b.reads()).toBe(3)
    expect(a.reads()).toBe(2)
    a.stop(); b.stop()
  })
})
