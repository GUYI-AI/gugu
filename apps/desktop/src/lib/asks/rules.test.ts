import { describe, expect, it } from 'vitest'
import { localDay, starDue, withDeliveryDay } from './rules'

describe('withDeliveryDay', () => {
  it('counts a day once and stops at three', () => {
    expect(withDeliveryDay([], '2027-01-01')).toEqual(['2027-01-01'])
    const one = ['2027-01-01']
    expect(withDeliveryDay(one, '2027-01-01')).toBe(one)
    const three = ['2027-01-01', '2027-01-02', '2027-01-03']
    expect(withDeliveryDay(three, '2027-01-09')).toBe(three)
  })
})

describe('starDue', () => {
  const days = ['2027-01-01', '2027-01-02', '2027-01-03']

  it('needs three days, the first a week old', () => {
    expect(starDue(null, days.slice(0, 2), '2027-02-01')).toBe(false)
    expect(starDue(null, days, '2027-01-07')).toBe(false)
    expect(starDue(null, days, '2027-01-08')).toBe(true)
  })

  it('never asks an account that was shown the card, however it answered', () => {
    expect(starDue({ shownAt: 1 }, days, '2027-02-01')).toBe(false)
    expect(starDue({ shownAt: 1, openedAt: 2 }, days, '2027-02-01')).toBe(false)
  })
})

it('names the day on the person’s own calendar', () => {
  expect(localDay(new Date(2027, 0, 5, 23, 59).getTime())).toBe('2027-01-05')
})
