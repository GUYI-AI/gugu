import { expect, it } from 'vitest'
import { accountEmail } from '@gugu/core/shared/accountEmail'
import { caretAfter, displayPhone, isMainlandMobile, phoneDigits, spacedPhone } from '../../../../apps/desktop/src/lib/phoneNumber'

it('reads what was typed or pasted as the digits after +86', () => {
  expect(phoneDigits('+86 138-0013-8000')).toBe('13800138000')
  expect(phoneDigits('8613800138000')).toBe('13800138000')
  expect(phoneDigits('138 0013 80009')).toBe('13800138000')
  expect(isMainlandMobile('13800138000')).toBe(true)
  expect(isMainlandMobile('12800138000')).toBe(false)
  expect(isMainlandMobile('1380013800')).toBe(false)
})

it('spaces a number and keeps the caret by its digit', () => {
  expect(spacedPhone('13800138000')).toBe('138 0013 8000')
  expect(caretAfter('138 0013', 3)).toBe(3)
  expect(caretAfter('138 0013', 4)).toBe(5)
  expect(displayPhone('8613800138000')).toBe('+86 138 0013 8000')
  expect(displayPhone('8613800138000', true)).toBe('+86 138 **** 8000')
})

it('shows no email for an account that signs in by phone', () => {
  expect(accountEmail('a@machine.gugu.invalid')).toBe('')
  expect(accountEmail('')).toBe('')
  expect(accountEmail('a@example.test')).toBe('a@example.test')
})
