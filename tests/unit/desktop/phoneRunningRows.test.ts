import { describe, expect, it } from 'vitest'
import { phoneRunningRows } from '../../../apps/desktop/src/mobile/phoneRunningRows'

const group = { id: 'g', kind: 'group' } as const
const other = { id: 'h', kind: 'group' } as const
const direct = { id: 'dm', kind: 'dm', peer_user_id: 'a' } as const
const seats = { g: ['a', 'b'], h: ['b'] }
const mine = new Set(['a', 'b'])

describe('running filter on the phone', () => {
  it('counts the same agent only once and keeps each matching conversation', () => {
    expect(phoneRunningRows([group, other, direct], { a: 'working', b: 'working' }, seats, mine))
      .toEqual({ count: 2, rows: new Set(['g', 'h', 'dm']) })
  })
  it('counts only agents of the filtered rows', () => {
    expect(phoneRunningRows([other], { a: 'working', b: 'working' }, seats, mine)).toEqual({ count: 1, rows: new Set(['h']) })
    expect(phoneRunningRows([direct], { b: 'working' }, seats, mine)).toEqual({ count: 0, rows: new Set() })
  })
  it('leaves other people\'s agents out of the count and the filter', () => {
    expect(phoneRunningRows([group, other, direct], { a: 'working', b: 'working' }, seats, new Set(['a'])))
      .toEqual({ count: 1, rows: new Set(['g', 'dm']) })
  })
  it('never reports idle, missing or awaiting approval as running', () => {
    expect(phoneRunningRows([group, other, direct], { a: 'needs_user', b: 'idle' }, seats, mine))
      .toEqual({ count: 0, rows: new Set() })
  })
})
