import { describe, expect, it } from 'vitest'
import { phoneRunningRows } from '../../../apps/desktop/src/mobile/phoneRunningRows'

const group = { id: 'g', kind: 'group' } as const
const direct = { id: 'dm', kind: 'dm', peer_user_id: 'a' } as const
const topic = { id: 't', kind: 'topic', source_chat_id: 'g' } as const
const homes = new Map([['a', new Set(['g', 't'])], ['b', new Set(['t'])]])
const all = [group, direct, topic]

describe('running filter on the phone', () => {
  it('counts the same agent only once and keeps each matching conversation', () => {
    expect(phoneRunningRows(all, [group, direct], { a: 'working', b: 'offline' }, homes))
      .toEqual({ count: 1, rows: new Set(['dm', 'g']) })
  })
  it('counts only agents in the filtered rows, folding a topic under its source', () => {
    expect(phoneRunningRows(all, [group], { b: 'working' }, homes)).toEqual({ count: 1, rows: new Set(['g']) })
    expect(phoneRunningRows(all, [direct], { b: 'working' }, homes)).toEqual({ count: 0, rows: new Set() })
  })
  it('never reports idle, missing or awaiting approval as running', () => {
    expect(phoneRunningRows(all, [group, direct], { a: 'needs_user', b: 'idle' }, homes))
      .toEqual({ count: 0, rows: new Set() })
  })
})
