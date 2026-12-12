import { describe, expect, it } from 'vitest'
import { shouldShowTimeDivider } from '../../../../apps/desktop/src/components/chat/messageRowTime'
import { message } from '../../../support/testHarness'

const day = (hour: number, minute = 0, date = 11) => new Date(2026, 11, date, hour, minute)
const timeline = [day(2, 59), day(3, 2), day(3, 8)].map(date => message({ created_at: date.toISOString() }))

describe('signed phone group timeline separators', () => {
  it('omits the redundant initial today separator on phone, not desktop', () => {
    expect(shouldShowTimeDivider(timeline, 0, day(3, 3))).toBe(false)
    expect(shouldShowTimeDivider(timeline, 0)).toBe(true)
  })
  it('keeps prior date and real time-gap separators not drawn in the signed sample', () => {
    expect(shouldShowTimeDivider(timeline, 0, day(3, 3, 12))).toBe(true)
    expect(shouldShowTimeDivider(timeline, 1, day(3, 3))).toBe(false)
    expect(shouldShowTimeDivider(timeline, 2, day(3, 10))).toBe(true)
  })
})
