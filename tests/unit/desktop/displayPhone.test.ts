import { expect, it } from 'vitest'
import { displayPhone } from '@gugu/core/shared/displayPhone'

it('shows a mainland number spaced, or with its middle four hidden', () => {
  expect(displayPhone('8613800138000')).toBe('+86 138 0013 8000')
  expect(displayPhone('8613800138000', true)).toBe('+86 138 **** 8000')
})

it('never masks another number into the whole of it', () => {
  expect(displayPhone('85291234567', true)).toBe('+**** 4567')
  expect(displayPhone('14155550123', true)).toBe('+**** 0123')
  expect(displayPhone('123456', true)).toBe('+**** 56')
  expect(displayPhone('14155550123')).toBe('+14155550123')
})
