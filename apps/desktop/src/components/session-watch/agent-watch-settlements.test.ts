import { describe, expect, it } from 'vitest'
import { mergeSettlements } from './agent-watch-store'

describe('mergeSettlements', () => {
  it('keeps the same object for a batch without settlements: a streamed reply does not look like a new ask to its readers', () => {
    const current = Object.freeze({})
    expect(mergeSettlements(current, [])).toBe(current)
    expect(mergeSettlements(current, [], true)).toBe(current)
  })
})
