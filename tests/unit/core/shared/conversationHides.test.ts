import { describe, expect, it } from 'vitest'
import { applyConversationHides, chatAttention, conversationHideMark, liveConversationHides, visibleConversationRows } from '@gugu/core/shared/ui/chatModels'
import { chat } from '../../../support/testHarness'

const at = (minute: number) => `2026-12-03T10:${String(minute).padStart(2, '0')}:00Z`

describe('local conversation hides', () => {
  it('a hidden row stays hidden until it shows newer activity, then its hide is dropped', () => {
    const rows = [chat({ id: 'd', kind: 'dm', last_message_at: at(1) })]
    const hides = { d: conversationHideMark(rows, 'd') }
    expect(liveConversationHides(rows, hides)).toBe(hides)
    expect(visibleConversationRows(applyConversationHides(rows, hides))).toEqual([])
    const newer = [chat({ id: 'd', kind: 'dm', last_message_at: at(2) })]
    expect(liveConversationHides(newer, hides)).toEqual({})
  })

  it('a row with no activity yet comes back at its first message', () => {
    const empty = [chat({ id: 'd', kind: 'dm', last_message_at: null })]
    const hides = { d: conversationHideMark(empty, 'd') }
    expect(hides).toEqual({ d: '' })
    expect(liveConversationHides(empty, hides)).toBe(hides)
    expect(liveConversationHides([chat({ id: 'd', kind: 'dm', last_message_at: at(1) })], hides)).toEqual({})
  })

  it('a hidden group hides its topics, and a topic message newer than the hide brings the group back', () => {
    const rows = [chat({ id: 'g', kind: 'group', last_message_at: at(1) }),
      chat({ id: 't', kind: 'topic', source_chat_id: 'g', last_message_at: at(5), calls: 2 })]
    // The mark is the group's latest activity, its topics' included: hiding does not undo itself.
    const hides = { g: conversationHideMark(rows, 'g') }
    expect(hides).toEqual({ g: at(5) })
    const shown = applyConversationHides(rows, liveConversationHides(rows, hides))
    expect(visibleConversationRows(shown)).toEqual([])
    expect(chatAttention(shown[1]!).callsYou).toBe(0)
    const later = [rows[0]!, { ...rows[1]!, last_message_at: at(6) }]
    expect(liveConversationHides(later, hides)).toEqual({})
  })

  it('keeps the hide of a row the list does not hold yet', () => {
    const hides = { gone: at(1) }
    expect(liveConversationHides([], hides)).toBe(hides)
  })
})
