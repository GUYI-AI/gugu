import { describe, expect, it } from 'vitest'
import { creationMessageId } from '@shared/core/sessions/session-life'
import { createStandInTimeline } from './stand-in-timeline'

/**
 * gd#2304 — the stand-in, the host's own first pending row and the page's drawn creation turn all mean the same
 * message. They must carry the same id: anything that reconciles them does it by id, so a second id means the same
 * words drawn twice (measured on a real build: up to 7.3 s while the agent started).
 */
describe('the stand-in timeline names the first message as everything else does', () => {
  const sessionId = 'conv-1'
  const firstMessage = 'Build the release notes'

  const userMessageIds = async (timeline: ReturnType<typeof createStandInTimeline>) =>
    (await timeline.getSnapshot()).turns.flatMap(turn => turn.items
      .filter(item => item.kind === 'message' && item.role === 'user')
      .map(item => item.id))

  it('uses the id the message has everywhere else, ❌ one of its own', async () => {
    const id = creationMessageId({ id: sessionId, initialMessageId: undefined }, 0)
    const timeline = createStandInTimeline({ sessionId, firstMessage, firstMessageId: id, createdAt: 1 })
    expect((await userMessageIds(timeline))).toEqual([id])
  })

  // The ordinary path: nothing minted an id at the creation surface, so both sides fall back to the same one.
  it('with no initialMessageId both sides land on <sessionId>:creation:0', async () => {
    const fromShared = creationMessageId({ id: sessionId, initialMessageId: undefined }, 0)
    expect(fromShared).toBe(`${sessionId}:creation:0`)
    const timeline = createStandInTimeline({ sessionId, firstMessage, firstMessageId: fromShared, createdAt: 1 })
    expect((await userMessageIds(timeline))).toEqual([`${sessionId}:creation:0`])
  })

  // A creation surface that minted its own id (an Agent card) keeps it, and the stand-in follows.
  it('an id minted at the creation surface is the one the stand-in uses', async () => {
    const minted = creationMessageId({ id: sessionId, initialMessageId: 'minted-abc' }, 0)
    expect(minted).toBe('minted-abc')
    const timeline = createStandInTimeline({ sessionId, firstMessage, firstMessageId: minted, createdAt: 1 })
    expect((await userMessageIds(timeline))).toEqual(['minted-abc'])
  })

  it('no first message is an empty transcript, as before', async () => {
    const timeline = createStandInTimeline({ sessionId, firstMessage: null, firstMessageId: 'unused', createdAt: 1 })
    expect((await timeline.getSnapshot()).turns).toEqual([])
  })
})
